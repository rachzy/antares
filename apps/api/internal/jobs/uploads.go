package jobs

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// UploadSummary is the metadata of the cleaned curve, independent of catalog caches.
type UploadSummary struct {
	Target      TargetInfo `json:"target"`
	Mission     string     `json:"mission"`
	Observation string     `json:"observation"`
	SpanDays    float64    `json:"span_days"`
	Points      int        `json:"points"`
	ExpiresAt   time.Time  `json:"expires_at"`
}

// Uploads owns temporary files and pins them while a job or validation is using them.
type Uploads struct {
	mu     sync.Mutex
	dir    string
	clock  func() time.Time
	files  map[string]*upload
	jobs   map[string]string
	active chan struct{}
}

type upload struct {
	path    string
	summary UploadSummary
	refs    int
	removed bool
	cancel  context.CancelFunc
}

// ErrCapacity signals bounded upload storage or worker capacity is full.
var ErrCapacity = errors.New("upload capacity reached")

// NewUploads cleans up files left by an interrupted API process.
func NewUploads(dir string, clock func() time.Time) (*Uploads, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if e.Type().IsRegular() && strings.HasPrefix(e.Name(), "curve-") {
			if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
				return nil, err
			}
		}
	}
	return &Uploads{
		dir: dir, clock: clock,
		files: make(map[string]*upload), jobs: make(map[string]string),
		active: make(chan struct{}, 2),
	}, nil
}

// Receive spools the request before opening a validation RPC. Only successful validation
// publishes metadata and enables extraction. The caller limits the byte stream.
func (u *Uploads) Receive(ctx context.Context, src io.Reader, validate func(context.Context, string, io.Reader) (UploadSummary, error)) (UploadSummary, error) {
	select {
	case u.active <- struct{}{}:
		defer func() { <-u.active }()
	default:
		return UploadSummary{}, ErrCapacity
	}
	token, err := NewToken()
	if err != nil {
		return UploadSummary{}, err
	}
	id := HashToken(token)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	u.mu.Lock()
	if len(u.files) >= 32 {
		u.mu.Unlock()
		return UploadSummary{}, ErrCapacity
	}
	f, err := os.CreateTemp(u.dir, "curve-")
	if err != nil {
		u.mu.Unlock()
		return UploadSummary{}, err
	}
	entry := &upload{path: f.Name(), refs: 1, cancel: cancel}
	u.files[id] = entry
	u.mu.Unlock()
	defer func() {
		f.Close()
		u.mu.Lock()
		defer u.mu.Unlock()
		entry.cancel = nil
		entry.refs--
		u.collect(id)
	}()
	if _, err = io.Copy(f, src); err != nil {
		return UploadSummary{}, err
	}
	if _, err = f.Seek(0, 0); err != nil {
		return UploadSummary{}, err
	}
	result, err := validate(ctx, token, f)
	if err != nil {
		return UploadSummary{}, err
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return UploadSummary{}, err
	}
	result.ExpiresAt = u.clock().Add(time.Hour)
	entry.summary = result
	return result, nil
}

// Remove prevents new jobs immediately and cancels validation if it is still running.
func (u *Uploads) Remove(token string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	id := HashToken(token)
	if e := u.files[id]; e != nil {
		e.removed = true
		if e.cancel != nil {
			e.cancel()
		}
		u.collect(id)
	}
}

func (u *Uploads) collect(id string) {
	e := u.files[id]
	if e != nil && e.refs == 0 && (e.removed || !u.clock().Before(e.summary.ExpiresAt)) {
		if err := os.Remove(e.path); err == nil || os.IsNotExist(err) {
			delete(u.files, id)
		}
	}
}

// Sweep retries deletions and collects expired, unused uploads.
func (u *Uploads) Sweep() {
	u.mu.Lock()
	defer u.mu.Unlock()
	for id := range u.files {
		u.collect(id)
	}
}

// Acquire pins a validated file across the database transaction that joins or creates a job.
func (u *Uploads) Acquire(token string) (string, UploadSummary, bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	id := HashToken(token)
	e := u.files[id]
	if e == nil || e.removed || !u.clock().Before(e.summary.ExpiresAt) {
		return "", UploadSummary{}, false
	}
	e.refs++
	return id, e.summary, true
}

// Assign transfers a pin to the created job, or releases it if the submission joined or failed.
func (u *Uploads) Assign(id, job string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if job != "" {
		u.jobs[job] = id
		return
	}
	u.files[id].refs--
	u.collect(id)
}

// Release frees the file pin after a job finishes or is dropped.
func (u *Uploads) Release(job string) {
	if u == nil {
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if id, ok := u.jobs[job]; ok {
		delete(u.jobs, job)
		u.files[id].refs--
		u.collect(id)
	}
}

func (u *Uploads) open(job string) (*os.File, error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	e := u.files[u.jobs[job]]
	if e == nil {
		return nil, ErrNotFound
	}
	return os.Open(e.path)
}
