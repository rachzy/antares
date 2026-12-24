package jobs

import (
	"context"
	"io"
	"os"
	"strings"
	"testing"
	"time"
)

func TestQueuedUploadSurvivesExpiry(t *testing.T) {
	now := time.Now()
	dir := t.TempDir()
	u, err := NewUploads(dir, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	var token string
	_, err = u.Receive(t.Context(), strings.NewReader("test"), func(_ context.Context, key string, _ io.Reader) (UploadSummary, error) {
		token = key
		return UploadSummary{}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	id, _, ok := u.Acquire(token)
	if !ok {
		t.Fatal("unavailable")
	}
	u.Assign(id, "job")
	now = now.Add(2 * time.Hour)
	u.Sweep()
	if _, _, ok = u.Acquire(token); ok {
		t.Fatal("expired upload available")
	}
	f, err := u.open("job")
	if err != nil {
		t.Fatal(err)
	}
	f.Close()
	u.Release("job")
	if files, err := os.ReadDir(dir); err != nil || len(files) > 0 {
		t.Fatal(files, err)
	}
}
