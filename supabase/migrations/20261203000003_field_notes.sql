-- Electronic field notes: prompts chosen from a template, answered on an event.
-- Answers are kept on the event with the prompts as they were then, so editing
-- a template later does not change earlier notes. Exported as Darwin Core
-- MeasurementOrFact, so new prompts need no new columns.

create table public.note_templates (
  id         uuid primary key,
  created_by uuid not null references public.profiles (id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 100),
  prompts    jsonb not null check (jsonb_typeof(prompts) = 'array' and length(prompts::text) < 50000),
  updated_at timestamptz not null default now()
);
create index note_templates_owner_idx on public.note_templates (created_by);
alter table public.note_templates enable row level security;
create policy "note templates: own" on public.note_templates
  for all to authenticated using (created_by = auth.uid()) with check (created_by = auth.uid());
revoke all on public.note_templates from anon;

-- [{ id, template, name, prompts, answers }]: one entry per template used.
alter table public.events add column field_data jsonb
  check (field_data is null or (jsonb_typeof(field_data) = 'array' and length(field_data::text) < 300000));

-- Copies of the templates a plan's team is offered first.
alter table public.event_plans add column templates jsonb
  check (templates is null or (jsonb_typeof(templates) = 'array' and length(templates::text) < 200000));
grant update (templates) on public.event_plans to authenticated;
