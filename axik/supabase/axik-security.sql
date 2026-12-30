-- ============================================================
-- Axik security schema for Supabase
-- Выполнить целиком в Supabase → SQL Editor (роль postgres).
-- Скрипт идемпотентный: его можно запускать повторно.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Таблицы
-- ------------------------------------------------------------
create table if not exists public.axik_user_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  chats jsonb not null default '[]'::jsonb,
  deleted jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.axik_user_data add column if not exists deleted jsonb not null default '{}'::jsonb;
alter table public.axik_user_data add column if not exists chats jsonb not null default '[]'::jsonb;
alter table public.axik_user_data add column if not exists updated_at timestamptz not null default now();

create table if not exists public.axik_memory (
  user_id uuid primary key references auth.users(id) on delete cascade,
  memory jsonb not null default '[]'::jsonb,
  cleared_at bigint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.axik_memory add column if not exists memory jsonb not null default '[]'::jsonb;
alter table public.axik_memory add column if not exists cleared_at bigint not null default 0;
alter table public.axik_memory add column if not exists updated_at timestamptz not null default now();

-- Общие чаты: доступ только по 32-символьному секретному id.
-- owner_id — единственный, кто может изменять чат; остальные читают по ссылке.
create table if not exists public.axik_shared (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  owner_id uuid references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.axik_shared add column if not exists data jsonb not null default '{}'::jsonb;
alter table public.axik_shared add column if not exists owner_id uuid references auth.users(id) on delete cascade;
alter table public.axik_shared add column if not exists created_at timestamptz not null default now();
alter table public.axik_shared add column if not exists updated_at timestamptz not null default now();
create index if not exists axik_shared_owner_idx on public.axik_shared(owner_id);
create index if not exists axik_shared_updated_idx on public.axik_shared(updated_at);

-- Жалобы на ответы ИИ. Читать их через клиентский API нельзя.
create table if not exists public.axik_reports (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  text text not null,
  created_at timestamptz not null default now(),
  constraint axik_reports_text_len check (char_length(btrim(text)) between 1 and 4000)
);
alter table public.axik_reports add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.axik_reports add column if not exists created_at timestamptz not null default now();
create index if not exists axik_reports_user_created_idx on public.axik_reports(user_id, created_at desc);

-- Внутренний журнал частоты запросов (rate limit). Клиентам недоступен.
create table if not exists public.axik_rate_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  bucket text not null check (bucket ~ '^[a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now()
);
create index if not exists axik_rate_events_lookup_idx on public.axik_rate_events(user_id, bucket, created_at desc);

-- ------------------------------------------------------------
-- 2. RLS: убираем старые политики и включаем строгий режим
-- ------------------------------------------------------------
do $$
declare p record;
begin
  for p in
    select policyname, tablename
    from pg_policies
    where schemaname = 'public'
      and tablename in ('axik_user_data','axik_memory','axik_shared','axik_reports','axik_rate_events')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

alter table public.axik_user_data enable row level security;
alter table public.axik_memory enable row level security;
alter table public.axik_shared enable row level security;
alter table public.axik_reports enable row level security;
alter table public.axik_rate_events enable row level security;

create policy "axik_user_data_own" on public.axik_user_data
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "axik_memory_own" on public.axik_memory
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "axik_reports_insert_own" on public.axik_reports
  for insert to authenticated
  with check (user_id = auth.uid());

-- Прямых прав на таблицы у клиентов нет: только RLS-политики выше и RPC ниже.
revoke all on public.axik_user_data, public.axik_memory, public.axik_shared,
              public.axik_reports, public.axik_rate_events from public, anon, authenticated;

grant select, insert, update, delete on public.axik_user_data to authenticated;
grant select, insert, update, delete on public.axik_memory to authenticated;
grant insert (text) on public.axik_reports to authenticated;

-- ------------------------------------------------------------
-- 3. Rate limit и очистка внутренних данных
-- ------------------------------------------------------------
create or replace function public.axik_rate_limit_user(
  p_user_id uuid,
  p_bucket text,
  p_limit integer,
  p_window_seconds integer
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_user_id is null then
    raise exception 'auth required' using errcode = '42501';
  end if;
  if p_bucket is null or p_bucket !~ '^[a-z0-9_]{1,40}$'
     or p_limit is null or p_limit < 1 or p_limit > 1000
     or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'bad rate limit arguments' using errcode = '22023';
  end if;

  -- Сериализуем проверку и вставку события для пары (пользователь, bucket),
  -- чтобы параллельные запросы не проскакивали лимит.
  perform pg_advisory_xact_lock(hashtext('axik_rate:' || p_user_id::text || ':' || p_bucket)::bigint);

  delete from public.axik_rate_events
   where user_id = p_user_id
     and created_at < now() - interval '2 days';

  select count(*) into v_count
    from public.axik_rate_events
   where user_id = p_user_id
     and bucket = p_bucket
     and created_at > now() - make_interval(secs => p_window_seconds);

  if v_count >= p_limit then
    raise exception 'rate limit exceeded' using errcode = 'P0001';
  end if;

  insert into public.axik_rate_events(user_id, bucket)
  values (p_user_id, p_bucket);
end;
$$;

-- Старая клиентская обёртка axik_rate_limit больше не нужна: лимиты считает
-- только Edge Function (service_role) через axik_rate_limit_user.
drop function if exists public.axik_rate_limit(text, integer, integer);

-- Удаление всех облачных данных текущего пользователя (кнопка «Сбросить»).
create or replace function public.axik_delete_my_data()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'auth required' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('axik_share:' || v_uid::text)::bigint);

  delete from public.axik_shared where owner_id = v_uid;
  delete from public.axik_user_data where user_id = v_uid;
  delete from public.axik_memory where user_id = v_uid;
  delete from public.axik_reports where user_id = v_uid;
  delete from public.axik_rate_events where user_id = v_uid;
end;
$$;

-- Подтверждение возраста 13+ записывается только сервером в app_metadata.
-- Пользователь не может изменить app_metadata напрямую через Supabase Auth API.
create or replace function public.axik_accept_age()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_meta jsonb;
begin
  if v_uid is null then
    raise exception 'auth required' using errcode = '42501';
  end if;

  select u.raw_app_meta_data into v_meta from auth.users u where u.id = v_uid;
  if not found then
    raise exception 'user not found' using errcode = 'P0001';
  end if;
  if coalesce(v_meta ->> 'age13', '') = 'true' then
    return;
  end if;

  perform public.axik_rate_limit_user(v_uid, 'accept_age', 10, 3600);

  update auth.users u
     set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('age13', true)
   where u.id = v_uid;
end;
$$;

-- ------------------------------------------------------------
-- 4. Жалобы: триггер ставит user_id, чистит текст и ограничивает частоту
-- ------------------------------------------------------------
create or replace function public.axik_reports_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'auth required' using errcode = '42501';
  end if;

  new.user_id := auth.uid();
  new.text := btrim(new.text);
  if new.text is null or char_length(new.text) < 1 or char_length(new.text) > 4000 then
    raise exception 'bad report' using errcode = '22023';
  end if;

  perform public.axik_rate_limit_user(new.user_id, 'report', 10, 3600);
  return new;
end;
$$;

drop trigger if exists axik_reports_before_insert on public.axik_reports;
create trigger axik_reports_before_insert
  before insert on public.axik_reports
  for each row execute function public.axik_reports_before_insert();

-- ------------------------------------------------------------
-- 5. Общие чаты: чтение по ссылке, запись только владельцем
-- ------------------------------------------------------------
-- Приводим сообщение к безопасному виду: только известные поля,
-- без docText/image/docName и прочих пользовательских данных.
create or replace function public.axik_clean_shared_message(p_msg jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_role text;
  v_mid text;
  v_content text;
  v_ts numeric;
  v_out jsonb;
  v_src jsonb;
  v_sources jsonb := '[]'::jsonb;
  v_k text;
  v_txt text;
begin
  if p_msg is null or jsonb_typeof(p_msg) <> 'object' then
    return null;
  end if;

  v_role := case when jsonb_typeof(p_msg -> 'role') = 'string' then p_msg ->> 'role' else '' end;
  if v_role not in ('user', 'assistant') then
    return null;
  end if;

  v_mid := case when jsonb_typeof(p_msg -> 'mid') = 'string' then p_msg ->> 'mid' else '' end;
  if v_mid !~ '^[A-Za-z0-9_-]{6,80}$' then
    return null;
  end if;

  v_content := case when jsonb_typeof(p_msg -> 'content') = 'string'
                    then left(p_msg ->> 'content', 100000) else '' end;

  if jsonb_typeof(p_msg -> 'ts') = 'number' then
    v_ts := least(greatest((p_msg ->> 'ts')::numeric, 0), 9999999999999);
  else
    v_ts := floor(extract(epoch from now()) * 1000);
  end if;

  v_out := jsonb_build_object(
    'mid', v_mid,
    'role', v_role,
    'content', v_content,
    'ts', v_ts
  );

  if jsonb_typeof(p_msg -> 'sources') = 'array' then
    for v_src in select value from jsonb_array_elements(p_msg -> 'sources') loop
      if jsonb_typeof(v_src) = 'object'
         and jsonb_typeof(v_src -> 'url') = 'string'
         and (v_src ->> 'url') ~* '^https?://' then
        v_sources := v_sources || jsonb_build_array(jsonb_build_object(
          'url', left(v_src ->> 'url', 2000),
          'title', left(coalesce(case when jsonb_typeof(v_src -> 'title') = 'string' then v_src ->> 'title' else '' end, ''), 200),
          'snippet', left(coalesce(case when jsonb_typeof(v_src -> 'snippet') = 'string' then v_src ->> 'snippet' else '' end, ''), 400)
        ));
        if jsonb_array_length(v_sources) >= 6 then
          exit;
        end if;
      end if;
    end loop;
    if jsonb_array_length(v_sources) > 0 then
      v_out := v_out || jsonb_build_object('sources', v_sources);
    end if;
  end if;

  foreach v_k in array array['webNote','model','cmd'] loop
    if jsonb_typeof(p_msg -> v_k) = 'string' then
      v_txt := left(p_msg ->> v_k, 300);
      if v_txt <> '' then
        v_out := v_out || jsonb_build_object(v_k, v_txt);
      end if;
    end if;
  end loop;

  foreach v_k in array array['forceWeb','error'] loop
    if (p_msg -> v_k) = 'true'::jsonb then
      v_out := v_out || jsonb_build_object(v_k, true);
    end if;
  end loop;

  return v_out;
end;
$$;

-- Чтение по ссылке. Возвращает только очищенные данные (даже если в старых
-- записях остались docText/image/docName) и признак _canWrite для текущего пользователя.
create or replace function public.axik_share_get(p_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_data jsonb;
  v_removed jsonb := '[]'::jsonb;
  v_msgs jsonb := '[]'::jsonb;
  v_title text;
  v_msg jsonb;
  v_clean jsonb;
begin
  if p_id is null or p_id !~ '^[a-f0-9]{32}$' then
    return null;
  end if;

  select s.owner_id, s.data
    into v_owner, v_data
    from public.axik_shared s
   where s.id = p_id
     and s.updated_at > now() - interval '90 days';
  if not found then
    return null;
  end if;

  if jsonb_typeof(v_data) is distinct from 'object' then
    v_data := '{}'::jsonb;
  end if;

  if jsonb_typeof(v_data -> 'removed') = 'array' then
    select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      into v_removed
      from (
        select x
          from jsonb_array_elements_text(v_data -> 'removed') as t(x)
         where x ~ '^[A-Za-z0-9_-]{6,80}$'
         order by x
         limit 500
      ) d;
  end if;

  if jsonb_typeof(v_data -> 'messages') = 'array' then
    for v_msg in select value from jsonb_array_elements(v_data -> 'messages') loop
      v_clean := public.axik_clean_shared_message(v_msg);
      if v_clean is not null and not (v_removed ? (v_clean ->> 'mid')) then
        v_msgs := v_msgs || jsonb_build_array(v_clean);
        exit when jsonb_array_length(v_msgs) >= 200;
      end if;
    end loop;
  end if;

  v_title := left(btrim(case when jsonb_typeof(v_data -> 'title') = 'string'
                             then v_data ->> 'title' else '' end), 120);
  if v_title = '' then
    v_title := 'Чат';
  end if;

  return jsonb_build_object(
    'title', v_title,
    'messages', v_msgs,
    'removed', v_removed,
    '_canWrite', (v_owner is not null and v_uid is not null and v_owner = v_uid)
  );
end;
$$;

-- Запись общего чата. Только владелец (owner_id = auth.uid()).
-- Старые записи без owner_id остаются доступны только для чтения.
create or replace function public.axik_share_put(p_id text, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_old jsonb;
  v_created boolean := false;
  v_old_msgs jsonb := '[]'::jsonb;
  v_new_msgs jsonb := '[]'::jsonb;
  v_removed jsonb := '[]'::jsonb;
  v_out_msgs jsonb := '[]'::jsonb;
  v_title text := '';
  v_msg jsonb;
  v_clean jsonb;
  v_mid text;
  v_added integer := 0;
  v_out jsonb;
begin
  if v_uid is null then
    raise exception 'auth required' using errcode = '42501';
  end if;
  if p_id is null or p_id !~ '^[a-f0-9]{32}$' then
    raise exception 'bad id' using errcode = '22023';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'bad data' using errcode = '22023';
  end if;
  if jsonb_typeof(p_data -> 'messages') is distinct from 'array' then
    raise exception 'bad data' using errcode = '22023';
  end if;
  if jsonb_array_length(p_data -> 'messages') > 200 then
    raise exception 'too many messages' using errcode = '22023';
  end if;
  if octet_length(p_data::text) > 900000 then
    raise exception 'too large' using errcode = '22023';
  end if;

  -- Один владелец за раз: квоты (20 ссылок) и лимиты не обходятся параллельными вызовами.
  perform pg_advisory_xact_lock(hashtext('axik_share:' || v_uid::text)::bigint);

  select s.owner_id, s.data
    into v_owner, v_old
    from public.axik_shared s
   where s.id = p_id
     for update;

  if not found then
    perform public.axik_rate_limit_user(v_uid, 'share_create', 10, 3600);
    perform public.axik_rate_limit_user(v_uid, 'share_write', 30, 60);
    if (select count(*) from public.axik_shared s where s.owner_id = v_uid) >= 20 then
      raise exception 'share limit reached' using errcode = 'P0001';
    end if;
    v_owner := v_uid;
    v_old := '{}'::jsonb;
    v_created := true;
  else
    if v_owner is null or v_owner <> v_uid then
      raise exception 'not share owner' using errcode = '42501';
    end if;
    perform public.axik_rate_limit_user(v_uid, 'share_write', 30, 60);
  end if;

  -- Объединённый список скрытых сообщений (только mid, не больше 500).
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
    into v_removed
    from (
      select x
        from (
          select jsonb_array_elements_text(
                   case when jsonb_typeof(v_old -> 'removed') = 'array' then v_old -> 'removed' else '[]'::jsonb end
                 ) as x
          union
          select jsonb_array_elements_text(
                   case when jsonb_typeof(p_data -> 'removed') = 'array' then p_data -> 'removed' else '[]'::jsonb end
                 ) as x
        ) u
       where x ~ '^[A-Za-z0-9_-]{6,80}$'
       order by x
       limit 500
    ) d;

  -- Чистим старые сообщения (на случай legacy-данных с docName/image/docText).
  if jsonb_typeof(v_old -> 'messages') = 'array' then
    for v_msg in select value from jsonb_array_elements(v_old -> 'messages') loop
      v_clean := public.axik_clean_shared_message(v_msg);
      if v_clean is not null then
        v_old_msgs := v_old_msgs || jsonb_build_array(v_clean);
      end if;
    end loop;
  end if;

  -- Добавляем только новые сообщения: существующие mid перезаписать нельзя.
  for v_msg in select value from jsonb_array_elements(p_data -> 'messages') loop
    v_clean := public.axik_clean_shared_message(v_msg);
    if v_clean is null then
      continue;
    end if;
    v_mid := v_clean ->> 'mid';
    if exists (select 1 from jsonb_array_elements(v_old_msgs) e where e ->> 'mid' = v_mid) then
      continue;
    end if;
    if exists (select 1 from jsonb_array_elements(v_new_msgs) e where e ->> 'mid' = v_mid) then
      continue;
    end if;
    v_new_msgs := v_new_msgs || jsonb_build_array(v_clean);
    v_added := v_added + 1;
    if v_added >= 200 then
      exit;
    end if;
  end loop;

  -- Оставляем 200 самых свежих сообщений, исключая скрытые, и сортируем по времени.
  select coalesce(jsonb_agg(m order by ts), '[]'::jsonb)
    into v_out_msgs
    from (
      select m, (m ->> 'ts')::numeric as ts
        from jsonb_array_elements(v_old_msgs || v_new_msgs) m
       where not (v_removed ? (m ->> 'mid'))
       order by (m ->> 'ts')::numeric desc
       limit 200
    ) t;

  v_title := left(btrim(coalesce(
    case when jsonb_typeof(p_data -> 'title') = 'string' then p_data ->> 'title' else '' end,
    ''
  )), 120);
  if v_title = '' then
    v_title := left(coalesce(
      case when jsonb_typeof(v_old -> 'title') = 'string' then v_old ->> 'title' else '' end,
      ''
    ), 120);
  end if;
  if v_title = '' then
    v_title := 'Чат';
  end if;

  v_out := jsonb_build_object(
    'title', v_title,
    'messages', v_out_msgs,
    'removed', v_removed
  );

  if octet_length(v_out::text) > 1000000 then
    raise exception 'chat too large' using errcode = '22023';
  end if;

  if v_created then
    insert into public.axik_shared(id, data, owner_id, created_at, updated_at)
    values (p_id, v_out, v_uid, now(), now());
  else
    update public.axik_shared
       set data = v_out,
           updated_at = now()
     where id = p_id;
  end if;
end;
$$;

-- Отзыв ссылки владельцем.
create or replace function public.axik_share_delete(p_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'auth required' using errcode = '42501';
  end if;
  if p_id is null or p_id !~ '^[a-f0-9]{32}$' then
    raise exception 'bad id' using errcode = '22023';
  end if;

  -- Сериализуем с axik_share_put/axik_delete_my_data того же владельца.
  perform pg_advisory_xact_lock(hashtext('axik_share:' || v_uid::text)::bigint);

  delete from public.axik_shared s
   where s.id = p_id
     and s.owner_id = v_uid;

  if not found then
    raise exception 'not share owner' using errcode = '42501';
  end if;
end;
$$;

-- TTL: ссылки, которые не обновлялись 90 дней, не читаются (см. axik_share_get) и удаляются этой функцией.
-- Запускать по расписанию, например через pg_cron:
--   select cron.schedule('axik-cleanup-shares', '0 3 * * *', $$select public.axik_cleanup_expired_shares()$$);
create or replace function public.axik_cleanup_expired_shares()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  delete from public.axik_shared where updated_at < now() - interval '90 days';
  get diagnostics v_count = row_count;
  delete from public.axik_rate_events where created_at < now() - interval '2 days';
  return v_count;
end;
$$;

-- ------------------------------------------------------------
-- 6. Права на функции (EXECUTE по умолчанию у PUBLIC отзываем везде)
-- ------------------------------------------------------------
revoke all on function public.axik_rate_limit_user(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.axik_rate_limit_user(uuid, text, integer, integer) to service_role;

revoke all on function public.axik_clean_shared_message(jsonb) from public, anon, authenticated;

revoke all on function public.axik_delete_my_data() from public, anon;
grant execute on function public.axik_delete_my_data() to authenticated;

revoke all on function public.axik_accept_age() from public, anon;
grant execute on function public.axik_accept_age() to authenticated;

revoke all on function public.axik_reports_before_insert() from public, anon, authenticated;

revoke all on function public.axik_share_get(text) from public;
grant execute on function public.axik_share_get(text) to anon, authenticated;

revoke all on function public.axik_share_put(text, jsonb) from public, anon;
grant execute on function public.axik_share_put(text, jsonb) to authenticated;

revoke all on function public.axik_share_delete(text) from public, anon;
grant execute on function public.axik_share_delete(text) to authenticated;

revoke all on function public.axik_cleanup_expired_shares() from public, anon, authenticated;
grant execute on function public.axik_cleanup_expired_shares() to service_role;

-- Проверка после выполнения (должно вернуться 5 таблиц с rowsecurity = true):
-- select tablename, rowsecurity from pg_tables
--  where schemaname = 'public'
--    and tablename in ('axik_user_data','axik_memory','axik_shared','axik_reports','axik_rate_events');
