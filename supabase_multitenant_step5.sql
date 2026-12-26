-- ============================================================================
-- PREPCBT HYBRID MULTI-TENANT — STEP 5: STAFF ASSIGNMENT & TENANT RLS POLICIES
-- Extends candidates & scheduled_exams RLS for institution staff and adds
-- assign_institution_member_by_email / get_institution_members RPCs.
-- ============================================================================

-- 1. Ensure candidates has institution_id for direct tenant scoping
alter table public.candidates
  add column if not exists institution_id uuid references public.institutions(id) on delete set null;

create index if not exists idx_candidates_institution_id on public.candidates(institution_id);

-- 2. Tenant-aware RLS for candidates & scheduled_exams & exam_history
drop policy if exists "Admins full access to candidates" on public.candidates;
create policy "Candidates tenant isolation"
  on public.candidates for all
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  )
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  );

drop policy if exists "Admins full access to scheduled_exams" on public.scheduled_exams;
create policy "Scheduled exams tenant isolation"
  on public.scheduled_exams for all
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  )
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  );

drop policy if exists "Admins full access to exam_history" on public.exam_history;
create policy "Exam history tenant isolation"
  on public.exam_history for all
  using (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  )
  with check (
    public.is_platform_admin()
    or (institution_id is not null and public.has_institution_role(institution_id, array['owner', 'admin', 'exam_officer']))
  );

-- 3. Assign Institution Owner / Admin / Exam Officer by Supabase Auth Email
create or replace function public.assign_institution_member_by_email(
  p_institution_id uuid,
  p_email text,
  p_role text default 'owner'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target_user_id uuid;
  v_clean_email text := lower(trim(coalesce(p_email, '')));
  v_clean_role text := lower(trim(coalesce(p_role, 'owner')));
begin
  if not (public.is_platform_admin() or public.has_institution_role(p_institution_id, array['owner'])) then
    raise exception 'Only Platform Super Admins or Institution Owners can assign staff.';
  end if;

  if v_clean_role not in ('owner', 'admin', 'exam_officer') then
    raise exception 'Invalid role. Allowed roles: owner, admin, exam_officer.';
  end if;

  select id into v_target_user_id
  from auth.users
  where lower(email) = v_clean_email
  limit 1;

  if v_target_user_id is null then
    raise exception 'No Supabase Auth user found for %. Create their account in Supabase Authentication -> Users first.', v_clean_email;
  end if;

  insert into public.institution_memberships (institution_id, user_id, role, status)
  values (p_institution_id, v_target_user_id, v_clean_role, 'active')
  on conflict (institution_id, user_id)
  do update set role = excluded.role, status = 'active';

  if v_clean_role = 'owner' then
    update public.institutions
    set owner_user_id = v_target_user_id, updated_at = timezone('utc'::text, now())
    where id = p_institution_id and owner_user_id is null;
  end if;

  return jsonb_build_object(
    'success', true,
    'institutionId', p_institution_id,
    'userId', v_target_user_id,
    'email', v_clean_email,
    'role', v_clean_role
  );
end;
$$;

grant execute on function public.assign_institution_member_by_email(uuid, text, text) to authenticated;

-- 4. List staff members for an institution
create or replace function public.get_institution_members(
  p_institution_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (public.is_platform_admin() or public.has_institution_role(p_institution_id, array['owner', 'admin'])) then
    raise exception 'Unauthorised to view institution staff.';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'userId', m.user_id,
        'email', coalesce(u.email, ''),
        'role', m.role,
        'status', m.status,
        'createdAt', m.created_at
      )
      order by m.created_at asc
    )
    from public.institution_memberships m
    left join auth.users u on u.id = m.user_id
    where m.institution_id = p_institution_id
  ), '[]'::jsonb);
end;
$$;

grant execute on function public.get_institution_members(uuid) to authenticated;
