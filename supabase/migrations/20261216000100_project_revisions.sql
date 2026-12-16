-- Project revision lineage and safe server-side duplication.
alter table public.projects
  add column if not exists parent_project_id uuid null references public.projects(id) on delete set null,
  add column if not exists revision_number integer not null default 0;

create index if not exists projects_parent_project_id_idx
  on public.projects(parent_project_id);

create unique index if not exists projects_parent_revision_unique
  on public.projects(parent_project_id, revision_number)
  where parent_project_id is not null;

create or replace function public.clone_project(p_project_id uuid, p_name text default null)
returns uuid
language plpgsql
set search_path to ''
as $function$
declare
  v_source public.projects%rowtype;
  v_root public.projects%rowtype;
  v_root_id uuid;
  v_new_project_id uuid;
  v_revision integer;
  v_new_line_id uuid;
  v_line record;
  v_extra record;
  v_line_map jsonb := '{}'::jsonb;
  v_new_name text;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;

  select * into v_source from public.projects
  where id = p_project_id
    and (user_id = (select auth.uid()) or (select private.is_catalog_admin()));
  if not found then
    raise exception 'Project not found or not accessible' using errcode = '42501';
  end if;

  v_root_id := coalesce(v_source.parent_project_id, v_source.id);
  select * into v_root from public.projects
  where id = v_root_id
    and (user_id = (select auth.uid()) or (select private.is_catalog_admin()))
  for update;
  if not found then
    raise exception 'Original project not found or not accessible' using errcode = '42501';
  end if;

  select coalesce(max(revision_number), 0) + 1 into v_revision
  from public.projects where parent_project_id = v_root_id;
  v_new_name := coalesce(nullif(trim(p_name), ''), v_root.name || ' - Revisi ' || v_revision);

  insert into public.projects (user_id, name, location, floor, parent_project_id, revision_number)
  values ((select auth.uid()), v_new_name, v_source.location, v_source.floor, v_root_id, v_revision)
  returning id into v_new_project_id;

  for v_line in select * from public.project_model_lines
    where project_id = v_source.id order by created_at, id
  loop
    v_new_line_id := gen_random_uuid();
    v_line_map := v_line_map || jsonb_build_object(v_line.id::text, v_new_line_id::text);
    insert into public.project_model_lines (
      id, project_id, model_code, inputs, model_count, formula_snapshot,
      result_snapshot, price_catalog_id, price_variant_id
    ) values (
      v_new_line_id, v_new_project_id, v_line.model_code, v_line.inputs,
      v_line.model_count, v_line.formula_snapshot, v_line.result_snapshot,
      v_line.price_catalog_id, v_line.price_variant_id
    );
  end loop;

  insert into public.project_material_prices (
    project_id, material_code, name_snapshot, unit_snapshot, unit_price, updated_at
  )
  select v_new_project_id, material_code, name_snapshot, unit_snapshot, unit_price, now()
  from public.project_material_prices where project_id = v_source.id;

  insert into public.project_line_price_snapshots (
    project_id, material_code, catalog_id, variant_id, name_snapshot, unit_snapshot,
    unit_price, component_id, price_version, expression_snapshot, updated_at
  )
  select v_new_project_id, material_code, catalog_id, variant_id, name_snapshot,
    unit_snapshot, unit_price, component_id, price_version, expression_snapshot, now()
  from public.project_line_price_snapshots where project_id = v_source.id;

  for v_extra in select * from public.project_extra_materials
    where project_id = v_source.id order by position, created_at, id
  loop
    insert into public.project_extra_materials (
      project_id, model_line_id, name_snapshot, unit_snapshot, quantity, catalog_id,
      variant_id, component_id, unit_price, price_version, expression_snapshot,
      position, updated_at
    ) values (
      v_new_project_id,
      case when v_extra.model_line_id is null then null
        else nullif(v_line_map ->> v_extra.model_line_id::text, '')::uuid end,
      v_extra.name_snapshot, v_extra.unit_snapshot, v_extra.quantity, v_extra.catalog_id,
      v_extra.variant_id, v_extra.component_id, v_extra.unit_price, v_extra.price_version,
      v_extra.expression_snapshot, v_extra.position, now()
    );
  end loop;

  return v_new_project_id;
end;
$function$;

revoke all on function public.clone_project(uuid, text) from public;
grant execute on function public.clone_project(uuid, text) to authenticated;
