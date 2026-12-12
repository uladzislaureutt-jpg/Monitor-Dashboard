-- 25 provider requests/day, one reserved. Rolling 30-day working allowance.
update public.l_news_assistant2_settings set thenews_reserve=1,thenews_per_run=24,thenews_daily_requests=24,thenews_monthly_requests=720,updated_at=now() where id;
