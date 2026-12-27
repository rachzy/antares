export type Mission = 'Kepler' | 'K2' | 'TESS';

export type ApiErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'too_large'
  | 'unprocessable'
  | 'unavailable'
  | 'busy'
  | 'internal';

export interface Health {
  upload_bytes?: number;
  status: 'ok';
  ready: boolean;
  shaula_version: string;
  fang_version: string;
}

export interface ResolveRequest {
  query?: string;
  mission?: string;
  ra_deg?: number;
  dec_deg?: number;
}

export interface Target {
  catalog: string;
  catalog_id: string;
  display_name: string;
  designation: string;
  ra_deg: number;
  dec_deg: number;
}

export interface Planet {
  name: string;
  period_days?: number;
  radius_earth?: number;
  confirmation: 'confirmed' | 'candidate';
}

export interface StarDetails {
  aliases: string[];
  spectral_type?: string;
  object_type?: string;
  distance_ly?: number;
  teff_k?: number;
  radius_solar?: number;
  mass_solar?: number;
  magnitude?: number;
  magnitude_band?: 'G' | 'V' | 'Kepler';
  planets: Planet[];
  sources: string[];
}

export interface StarInfo {
  target: Target;
  star: StarDetails;
}

export interface ExtractRequest {
  upload_token?: string;
  query?: string;
  ra_deg?: number;
  dec_deg?: number;
  mission?: string;
  sigma_clip?: number;
  download_all?: boolean;
  author?: string;
  exptime?: string;
  use_tls?: boolean;
  mask_eclipses?: boolean;
  force_refresh?: boolean;
  run_id?: string;
  star_id?: string;
}

export type AnalyzeRequest = ExtractRequest;

export type FeatureRow = Record<string, unknown>;
export type PredictionRow = Record<string, unknown>;

export interface JobResult {
  target: Target;
  cached: boolean;
  shaula_version: string;
  features: FeatureRow[];
  features_hash?: string;
  model_run_id?: string;
  schema_version?: number;
  predictions?: PredictionRow[];
}

export interface Done<Result = JobResult> {
  status: 'done';
  result: Result;
}

export interface Queued {
  status: 'queued' | 'running';
  token: string;
  subscription_path: string;
  position: number;
}

export type Job = Done | Queued;

export interface VetRequest {
  ra_deg: number;
  dec_deg: number;
  mission: string;
  download_all?: boolean;
  run_id: string;
  features_hash?: string;
}

export type GaiaAnswer = 'warning' | 'nothing_found' | 'not_enough_data';

export interface GaiaCheck {
  answer: GaiaAnswer;
  reason: string;
  numbers: Record<string, unknown> | null;
}

export interface VettedCandidate {
  index: number;
  period_days: number;
  t0_bjd: number;
  duration_hours?: number;
  depth?: number;
  answer: GaiaAnswer;
  orbit: GaiaCheck;
  swing: GaiaCheck;
  neighbour: GaiaCheck;
}

export interface VetResult {
  target: Target;
  cached: boolean;
  model_run_id: string;
  gaia_source_id?: string;
  gaia_release?: string;
  rules_version?: string;
  candidates: VettedCandidate[];
}

export type VetJob = Done<VetResult> | Queued;

export interface PredictRequest {
  features: FeatureRow[];
  run_id?: string;
  star_id?: string;
}

export interface PredictResult {
  model_run_id: string;
  schema_version: number;
  predictions: PredictionRow[];
  cached: boolean;
}

export interface Run {
  run_id: string;
  created_at: string;
  schema_version: number;
  selected_model: string;
  threshold: number;
}

export interface RunHyperparameters {
  run_id: string;
  selected_model: string;
  threshold: number;
  best_params: Record<string, Record<string, unknown>>;
}

export interface ConfusionMatrix {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  source: 'held_out' | 'cross_fit';
}

export interface RunDataset {
  run_id: string;
  selected_model: string;
  n_rows: number;
  n_stars: number;
  n_files: number;
  n_features: number;
  n_positive: number;
  n_negative: number;
  n_unlabelled: number;
  status_counts: Record<string, number>;
  confusion_matrices: Record<string, ConfusionMatrix>;
}

export interface SubscriptionEvent {
  seq: number;
  type: 'state' | 'progress' | 'result' | 'error';
  stage?: string;
  message?: string;
  fraction?: number;
  at: string;
  payload?: JobResult;
}

export interface Milestone {
  seq: number;
  stage: string;
  message: string;
  at: string;
}

export interface SubscriptionView {
  kind: 'extract' | 'analyze';
  state: 'queued' | 'running' | 'done' | 'failed' | 'dropped';
  position?: number;
  error?: string;
  result?: JobResult;
  milestones: Milestone[];
  last_seq: number;
}

export type VetView = Omit<SubscriptionView, 'kind' | 'result'> & {
  kind: 'vet';
  result?: VetResult;
};
