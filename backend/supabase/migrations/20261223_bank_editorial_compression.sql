-- Bank-BB 0.9.74: isolated technical accounting for the bank editorial AI.
-- Only the second project (caskauzffgfjxiwiexhf), service-role access only.
create table if not exists public.bank_editorial_ai_attempts (
  id uuid primary key,
  user_id uuid not null,
  document_uid text not null check (char_length(document_uid) between 1 and 200),
  requested_mode text not null check (requested_mode in ('auto','light','standard','maximum','extract')),
  effective_mode text check (effective_mode in ('light','standard','maximum','extract')),
  status text not null check (status in ('started','success','rejected','error')),
  mechanism text,
  provider text,
  model text,
  fallback_used boolean not null default false,
  request_count integer not null default 0 check (request_count between 0 and 8),
  usage jsonb not null default '{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}'::jsonb,
  error_code text,
  source_length integer,
  result_length integer,
  source_sha256 text,
  result_sha256 text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  applied_at timestamptz,
  applied_text_sha256 text,
  constraint bank_ai_applied_only_success check (applied_at is null or status = 'success')
);
create index if not exists bank_ai_attempts_user_doc on public.bank_editorial_ai_attempts(user_id, document_uid, created_at desc);
create index if not exists bank_ai_attempts_user_created on public.bank_editorial_ai_attempts(user_id, created_at desc);
create index if not exists bank_ai_attempts_document_applied on public.bank_editorial_ai_attempts(document_uid, user_id) where applied_at is not null;

create table if not exists public.bank_editorial_ai_calls (
  id bigint generated always as identity primary key,
  attempt_id uuid not null references public.bank_editorial_ai_attempts(id) on delete cascade,
  user_id uuid not null,
  provider text not null check (provider in ('groq','cloudflare')),
  model text not null,
  requested_mode text not null,
  effective_mode text not null,
  fallback boolean not null default false,
  attempt_no integer not null check (attempt_no between 1 and 8),
  status text not null check (status in ('ok','provider_error')),
  http_status integer,
  error_code text,
  prompt_tokens bigint not null default 0,
  completion_tokens bigint not null default 0,
  total_tokens bigint not null default 0,
  latency_ms integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists bank_ai_calls_attempt on public.bank_editorial_ai_calls(attempt_id);
create index if not exists bank_ai_calls_user_created on public.bank_editorial_ai_calls(user_id, created_at desc);

alter table public.bank_editorial_ai_attempts enable row level security;
alter table public.bank_editorial_ai_calls enable row level security;
revoke all on public.bank_editorial_ai_attempts from public, anon, authenticated;
revoke all on public.bank_editorial_ai_calls from public, anon, authenticated;
revoke all on sequence public.bank_editorial_ai_calls_id_seq from public, anon, authenticated;
grant select, insert, update on public.bank_editorial_ai_attempts to service_role;
grant select, insert on public.bank_editorial_ai_calls to service_role;
grant usage, select on sequence public.bank_editorial_ai_calls_id_seq to service_role;
