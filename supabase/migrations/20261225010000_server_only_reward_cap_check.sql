-- check_post_reward_cap is called only by the server (lib/safety-caps.ts with
-- the service key) and from inside SECURITY DEFINER post functions. It writes
-- rows, so browser roles must not be able to call it.
REVOKE ALL ON FUNCTION public.check_post_reward_cap(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_post_reward_cap(UUID, INTEGER) TO service_role;
