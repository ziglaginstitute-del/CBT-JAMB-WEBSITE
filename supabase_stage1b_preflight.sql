-- ============================================================================
-- PREPCBT STAGE 1B — READ-ONLY MIGRATION PREFLIGHT CHECKS (REVISED)
-- Safe to run anytime: performs ZERO writes, updates, deletes, or DDL.
-- Run this BEFORE executing supabase_stage1b_security_remediation.sql.
-- ============================================================================

-- 1. Detect duplicate non-null user_id values in public.candidates
select
  user_id,
  count(*) as duplicate_count,
  array_agg(id order by created_at asc) as candidate_ids,
  array_agg(username order by created_at asc) as usernames
from public.candidates
where user_id is not null
group by user_id
having count(*) > 1;

-- 2. Detect orphaned auth.users references (non-null user_id missing from auth.users)
--    across candidates, questions, scheduled_exams, and exam_history
select 'candidates' as table_name, c.id::text as record_id, c.user_id as invalid_user_id
from public.candidates c
left join auth.users u on u.id = c.user_id
where c.user_id is not null and u.id is null
union all
select 'questions' as table_name, q.id::text as record_id, q.user_id as invalid_user_id
from public.questions q
left join auth.users u on u.id = q.user_id
where q.user_id is not null and u.id is null
union all
select 'scheduled_exams' as table_name, s.id::text as record_id, s.user_id as invalid_user_id
from public.scheduled_exams s
left join auth.users u on u.id = s.user_id
where s.user_id is not null and u.id is null
union all
select 'exam_history' as table_name, h.id::text as record_id, h.user_id as invalid_user_id
from public.exam_history h
left join auth.users u on u.id = h.user_id
where h.user_id is not null and u.id is null;

-- 2b. Inspect all existing RLS policies on core & enrolment tables
select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual as using_expression,
  with_check as with_check_expression
from pg_catalog.pg_policies
where schemaname = 'public'
  and tablename in (
    'candidates', 'questions', 'scheduled_exams', 'exam_history',
    'candidate_independent_profiles', 'candidate_institution_enrollments'
  )
order by tablename, policyname;

-- 2c. Inspect table-level GRANT privileges separately from RLS policies
select
  table_name,
  grantee,
  privilege_type,
  is_grantable
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in (
    'candidates', 'questions', 'scheduled_exams', 'exam_history',
    'candidate_independent_profiles', 'candidate_institution_enrollments'
  )
order by table_name, grantee, privilege_type;

-- 2d. Inspect RLS activation (relrowsecurity & relforcerowsecurity) on all 6 tables
select
  n.nspname as schema_name,
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as force_rls_enabled,
  pg_catalog.pg_get_userbyid(c.relowner) as table_owner
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'candidates', 'questions', 'scheduled_exams', 'exam_history',
    'candidate_independent_profiles', 'candidate_institution_enrollments'
  )
order by c.relname;

-- 2e. Inspect column-level privileges on all 6 tables
select
  table_name,
  column_name,
  grantee,
  privilege_type
from information_schema.column_privileges
where table_schema = 'public'
  and table_name in (
    'candidates', 'questions', 'scheduled_exams', 'exam_history',
    'candidate_independent_profiles', 'candidate_institution_enrollments'
  )
order by table_name, column_name, grantee;

-- 2f. Inspect RPC security inventory (exact signature, owner, SECURITY DEFINER,
--     search_path, and EXECUTE grants for PUBLIC, anon, authenticated, service_role)
select
  p.proname as function_name,
  pg_catalog.pg_get_function_identity_arguments(p.oid) as function_signature,
  pg_catalog.pg_get_userbyid(p.proowner) as function_owner,
  case when p.prosecdef then 'SECURITY DEFINER' else 'SECURITY INVOKER' end as security_mode,
  coalesce(
    (select cfg from unnest(p.proconfig) as cfg where cfg like 'search_path=%' limit 1),
    '(unset)'
  ) as configured_search_path,
  coalesce(r.rolname, case when a.grantee = 0 then 'PUBLIC' else a.grantee::text end) as grantee,
  a.privilege_type
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid = p.pronamespace
cross join lateral pg_catalog.aclexplode(
  coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
) as a
left join pg_catalog.pg_roles r on r.oid = a.grantee
where n.nspname = 'public'
  and p.proname in (
    'is_platform_admin', 'has_institution_role', 'is_enrolled_candidate', 'is_admin',
    'get_public_scheduled_exams', 'get_candidate_workspace_exams',
    'get_practice_questions', 'get_hybrid_practice_questions',
    'verify_scheduled_exam_pin', 'submit_candidate_attempt',
    'candidate_login', 'candidate_register',
    'create_candidate_invitation', 'verify_candidate_invitation',
    'accept_candidate_invitation', 'revoke_candidate_invitation',
    'validate_school_registration_code', 'consume_school_code_registration',
    'revoke_school_registration_code', 'update_candidate_enrollment_status',
    'guard_independent_profile_fields'
  )
  and (a.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))
order by p.proname, grantee;

-- 3. Inspect ALL foreign keys (including composite FKs) on candidates, questions,
--    scheduled_exams, and exam_history, with full pg_get_constraintdef & nullability
select
  con.conname as constraint_name,
  cls.relname as table_name,
  pg_catalog.pg_get_constraintdef(con.oid, true) as full_fk_definition,
  (
    select array_agg(att.attname order by k.ord)
    from unnest(con.conkey) with ordinality as k(attnum, ord)
    join pg_catalog.pg_attribute att on att.attrelid = cls.oid and att.attnum = k.attnum
  ) as participating_columns,
  array_length(con.conkey, 1) > 1 as is_composite_fk,
  ref_ns.nspname || '.' || ref_cls.relname as referenced_table,
  case con.confdeltype
    when 'a' then 'NO ACTION'
    when 'r' then 'RESTRICT'
    when 'c' then 'CASCADE'
    when 'n' then 'SET NULL'
    when 'd' then 'SET DEFAULT'
    else con.confdeltype::text
  end as on_delete_action
from pg_catalog.pg_constraint con
join pg_catalog.pg_class cls on cls.oid = con.conrelid
join pg_catalog.pg_namespace ns on ns.oid = cls.relnamespace
join pg_catalog.pg_class ref_cls on ref_cls.oid = con.confrelid
join pg_catalog.pg_namespace ref_ns on ref_ns.oid = ref_cls.relnamespace
where con.contype = 'f'
  and ns.nspname = 'public'
  and cls.relname in ('candidates', 'questions', 'scheduled_exams', 'exam_history')
order by cls.relname, con.conname;

-- 4. Verify nullability of every proposed user_id column before ON DELETE SET NULL
select
  table_schema,
  table_name,
  column_name,
  data_type,
  is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name in ('candidates', 'questions', 'scheduled_exams', 'exam_history')
  and column_name = 'user_id'
order by table_name;

-- 5. Confirm exact location and schema of uuid_generate_v4() and gen_random_uuid()
select
  n.nspname as function_schema,
  p.proname as function_name,
  pg_catalog.pg_get_function_identity_arguments(p.oid) as args
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid = p.pronamespace
where p.proname in ('uuid_generate_v4', 'gen_random_uuid')
order by p.proname, n.nspname;

-- 6. Verify schema CREATE/USAGE privileges on schema public using aclexplode()
--    (PUBLIC is represented by grantee = 0 in nspacl, not a pg_roles entry)
select
  n.nspname as schema_name,
  coalesce(r.rolname, case when a.grantee = 0 then 'PUBLIC' else a.grantee::text end) as grantee,
  a.privilege_type,
  a.is_grantable
from pg_catalog.pg_namespace n
cross join lateral pg_catalog.aclexplode(
  coalesce(n.nspacl, pg_catalog.acldefault('n', n.nspowner))
) as a
left join pg_catalog.pg_roles r on r.oid = a.grantee
where n.nspname = 'public'
  and (a.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))
order by grantee, privilege_type;

-- 7. Detect duplicate institutional enrolments
select
  candidate_id,
  institution_id,
  count(*) as duplicate_count,
  array_agg(id order by enrolled_at asc) as enrollment_ids
from public.candidate_institution_enrollments
group by candidate_id, institution_id
having count(*) > 1;

-- 8. Detect inconsistent ownership & unresolved candidate ownership
select
  c.id as candidate_id,
  c.username,
  c.full_name,
  c.candidate_type,
  c.category,
  c.institution_id,
  c.scheduled_exam_id,
  case
    when c.candidate_type = 'independent' and c.institution_id is not null
      then 'Inconsistent: independent type with institution_id set'
    when c.candidate_type = 'institutional' and c.institution_id is null
      and not exists (select 1 from public.candidate_institution_enrollments e where e.candidate_id = c.id)
      then 'Inconsistent: institutional type with no institution_id or enrolment'
    else 'Unresolved ownership'
  end as ownership_issue
from public.candidates c
where (c.candidate_type = 'independent' and c.institution_id is not null)
   or (c.candidate_type = 'institutional' and c.institution_id is null
       and not exists (select 1 from public.candidate_institution_enrollments e where e.candidate_id = c.id))
   or (c.institution_id is null
       and not exists (select 1 from public.candidate_institution_enrollments e where e.candidate_id = c.id)
       and (c.scheduled_exam_id is not null or lower(coalesce(c.category, '')) not like '%self%'))
order by c.created_at desc;

-- 9. Detect potentially duplicated candidate identities (excluding NULL and empty strings)
select
  lower(trim(exam_result->>'email')) as normalized_email,
  count(*) as record_count,
  array_agg(id order by created_at asc) as candidate_ids,
  array_agg(username order by created_at asc) as usernames
from public.candidates
where nullif(trim(coalesce(exam_result->>'email', '')), '') is not null
group by 1
having count(*) > 1;

select
  lower(trim(username)) as normalized_username,
  count(*) as record_count,
  array_agg(id order by created_at asc) as candidate_ids
from public.candidates
where nullif(trim(coalesce(username, '')), '') is not null
group by 1
having count(*) > 1;
