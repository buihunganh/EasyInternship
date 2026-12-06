-- Google is the only external OAuth provider enabled for this project.
-- Keep the restriction when Supabase refreshes a session that began with OAuth.
create or replace function private.student_google_access_token(event jsonb)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if (event ->> 'authentication_method' = 'oauth'
      or event -> 'claims' -> 'amr' @> '[{"method":"oauth"}]'::jsonb)
     and not exists (
       select 1 from public.profiles
       where id = (event ->> 'user_id')::uuid and role = 'student' and status = 'active'
     ) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403,
      'message', 'google_student_only'
    ));
  end if;

  return jsonb_build_object('claims', event -> 'claims');
end;
$$;

revoke execute on function private.student_google_access_token(jsonb) from public, anon, authenticated;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.student_google_access_token(jsonb) to supabase_auth_admin;
