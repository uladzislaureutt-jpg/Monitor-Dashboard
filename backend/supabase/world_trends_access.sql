-- Global availability; operators still require an individual access grant.
INSERT INTO public.monitor_access(monitor_key,enabled,maintenance_message_ru,maintenance_message_be)
VALUES('world_trends',true,'','') ON CONFLICT(monitor_key) DO NOTHING;
