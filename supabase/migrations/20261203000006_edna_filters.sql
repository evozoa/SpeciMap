-- eDNA filters: a printed sticker for the filter's bag, and a kind of sample
-- that is water filtered at a place and time, not an organism.
alter table public.tag_batches drop constraint tag_batches_format_check;
alter table public.tag_batches add constraint tag_batches_format_check
  check (format in ('insert', 'punch', 'both', 'insert_2ml', 'fieldsheet', 'edna'));

alter table public.material_entities drop constraint material_entities_kind_check;
alter table public.material_entities add constraint material_entities_kind_check
  check (kind in ('individual', 'sorted_lot', 'mixed_lot', 'edna_filter'));

-- Water through this filter. Optional, and per filter: replicates from one
-- event often clog at different volumes. Whoever holds the filter can edit it.
alter table public.material_entities add column volume_filtered_ml double precision
  check (volume_filtered_ml >= 0 and volume_filtered_ml <= 1000000);
grant update (volume_filtered_ml) on public.material_entities to authenticated;
