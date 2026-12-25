-- ============================================================
--  BEBBO ZONE  -  complete database setup
--  Paste this whole file into: Supabase > SQL Editor > New query > Run
--  It is safe to run more than once.
--
--  How security works here:
--    * Browsers can only READ data for rooms they are a member of.
--    * The only direct write a browser can do is sending a chat message.
--    * Everything else (joining, dice rolls, token moves, host actions)
--      goes through the functions below, which check who is calling
--      with auth.uid() and check that the action is allowed.
-- ============================================================

create schema if not exists private;   -- internal helpers, not reachable from the browser


-- ------------------------------------------------------------
-- 1. TABLES
-- ------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  username    text unique not null check (username ~ '^[A-Za-z0-9_]{3,20}$'),
  avatar_url  text,
  created_at  timestamptz not null default now()
);
-- "Ali" and "ali" count as the same username
create unique index if not exists profiles_username_lower on public.profiles (lower(username));

create table if not exists public.rooms (
  id              uuid primary key default gen_random_uuid(),
  room_code       text unique not null,
  host_id         uuid references public.profiles(id) on delete set null,
  active_game     text check (active_game in ('truth_dare', 'ludo')),
  created_at      timestamptz not null default now(),
  players_version integer not null default 0,      -- goes up whenever the player list changes
  removed_ids     uuid[] not null default '{}'     -- players the host removed
);

create table if not exists public.room_players (
  id             uuid primary key default gen_random_uuid(),
  room_id        uuid not null references public.rooms(id) on delete cascade,
  user_id        uuid not null references public.profiles(id) on delete cascade,
  joined_at      timestamptz not null default clock_timestamp(),
  is_ludo_player boolean not null default false,
  is_muted       boolean not null default true,
  last_seen      timestamptz not null default now(),   -- used to drop players who closed the tab
  unique (room_id, user_id)
);
create index if not exists room_players_user on public.room_players (user_id);

create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references public.rooms(id) on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  message    text not null check (char_length(btrim(message)) between 1 and 300),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists messages_room_time on public.messages (room_id, created_at desc);

create table if not exists public.game_state (
  room_id          uuid primary key references public.rooms(id) on delete cascade,
  truth_dare_state jsonb,
  ludo_state       jsonb,
  music_state      jsonb,
  updated_at       timestamptz not null default clock_timestamp()
);


-- ------------------------------------------------------------
-- 2. PROFILE IS CREATED AUTOMATICALLY AFTER SIGN UP
-- ------------------------------------------------------------
create or replace function private.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_name text := btrim(coalesce(new.raw_user_meta_data->>'username', ''));
begin
  if v_name !~ '^[A-Za-z0-9_]{3,20}$' then
    v_name := 'player_' || left(replace(new.id::text, '-', ''), 10);
  end if;
  insert into public.profiles (id, username) values (new.id, v_name);
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

create or replace function public.username_available(p_username text)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.profiles where lower(username) = lower(btrim(p_username)));
$$;


-- ------------------------------------------------------------
-- 3. INTERNAL HELPERS
-- ------------------------------------------------------------
create or replace function private.is_member(p_room uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.room_players where room_id = p_room and user_id = auth.uid()
  );
$$;

-- Is the caller a member of the room behind the realtime channel "room:<id>"?
create or replace function private.is_topic_member(p_topic text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.room_players
    where user_id = auth.uid() and 'room:' || room_id::text = p_topic
  );
$$;

-- Locks the room so two actions can never run at the same moment,
-- and stops anyone who is not a member (or not the host, when required).
create or replace function private.lock_room(p_room uuid, p_host_only boolean default false)
returns public.rooms language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  if auth.uid() is null then raise exception 'Please log in first'; end if;
  select * into r from public.rooms where id = p_room for update;
  if not found or not private.is_member(p_room) then
    raise exception 'You are not in this room';
  end if;
  if p_host_only and r.host_id is distinct from auth.uid() then
    raise exception 'Only the host can do that';
  end if;
  return r;
end $$;

-- Any change to the player list bumps rooms.players_version,
-- which is what tells every browser to refresh its list.
create or replace function private.bump_players_version()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.rooms set players_version = players_version + 1
  where id = coalesce(new.room_id, old.room_id);
  return null;
end $$;

drop trigger if exists room_players_changed on public.room_players;
create trigger room_players_changed
  after insert or delete or update of is_ludo_player, is_muted on public.room_players
  for each row execute function private.bump_players_version();

-- Who plays after p_current in Truth & Dare (join order, wrapping around)
create or replace function private.next_player(p_room uuid, p_current uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select user_id from public.room_players
      where room_id = p_room and user_id <> p_current
      order by coalesce(joined_at > (select joined_at from public.room_players
                                     where room_id = p_room and user_id = p_current), false) desc,
               joined_at
      limit 1),
    p_current);
$$;

create or replace function private.td_new_turn(p_state jsonb, p_player uuid)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'phase', 'choose', 'current', p_player, 'type', null, 'index', null,
    'used',  coalesce(p_state->'used', '{"truth":[],"dare":[]}'::jsonb),
    'round', coalesce((p_state->>'round')::int, 0) + 1);
$$;


-- ------------------------------------------------------------
-- 4. LUDO RULES
--    A token position is: -1 = in the yard, 0-50 = on the track,
--    51-55 = coloured home lane, 56 = home.
--    Square on the board = (colour * 13 + position) % 52.
-- ------------------------------------------------------------
create or replace function private.ludo_movable(p_tokens jsonb, p_dice int)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(i order by i), '[]'::jsonb)
  from generate_series(0, 3) i
  where ((p_tokens->>i)::int = -1 and p_dice = 6)
     or ((p_tokens->>i)::int >= 0 and (p_tokens->>i)::int + p_dice <= 56);
$$;

-- Pass the turn to the next player who is still in the match
create or replace function private.ludo_next(s jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare n int := jsonb_array_length(s->'players'); t int := (s->>'turn')::int;
begin
  for i in 1..n loop
    t := (t + 1) % n;
    exit when not (s->'players'->t->>'left')::boolean;
  end loop;
  return s || jsonb_build_object('turn', t, 'phase', 'roll', 'dice', null, 'sixes', 0, 'movable', '[]'::jsonb);
end $$;

-- A player quit or disconnected
create or replace function private.ludo_drop(s jsonb, p_user uuid)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare idx int; remaining int; w int;
begin
  if s is null or s->>'status' <> 'playing' then return s; end if;
  select (o - 1)::int into idx from jsonb_array_elements(s->'players') with ordinality e(p, o)
    where p->>'id' = p_user::text and not (p->>'left')::boolean;
  if idx is null then return s; end if;

  s := jsonb_set(s, array['players', idx::text, 'left'], 'true');
  s := s || jsonb_build_object('seq', (s->>'seq')::int + 1,
                               'last', jsonb_build_object('type', 'left', 'player', idx));
  select count(*), min(o - 1) into remaining, w
    from jsonb_array_elements(s->'players') with ordinality e(p, o)
    where not (p->>'left')::boolean;

  if remaining = 0 then return '{"status":"lobby"}'::jsonb; end if;
  if remaining = 1 then
    return s || jsonb_build_object('status', 'finished', 'winner', w);
  end if;
  if (s->>'turn')::int = idx then s := private.ludo_next(s); end if;
  return s;
end $$;

create or replace function private.save_ludo(p_room uuid, s jsonb)
returns void language sql security definer set search_path = '' as $$
  update public.game_state set ludo_state = s, updated_at = clock_timestamp() where room_id = p_room;
$$;

-- Takes a player out of a room. Caller must already hold the room lock.
create or replace function private.remove_player(p_room uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_next uuid := private.next_player(p_room, p_user); g public.game_state;
begin
  delete from public.room_players where room_id = p_room and user_id = p_user;
  if not found then return; end if;

  if not exists (select 1 from public.room_players where room_id = p_room) then
    delete from public.rooms where id = p_room;      -- last one out: the room disappears
    return;
  end if;

  -- host left: the longest-waiting player who is still connected takes over
  update public.rooms set host_id = (
      select user_id from public.room_players where room_id = p_room
      order by (last_seen > now() - interval '45 seconds') desc, joined_at limit 1)
  where id = p_room and (host_id is null or host_id = p_user);

  select * into g from public.game_state where room_id = p_room;
  if g.truth_dare_state->>'current' = p_user::text then
    g.truth_dare_state := private.td_new_turn(g.truth_dare_state, v_next);
  end if;
  update public.game_state
    set truth_dare_state = g.truth_dare_state,
        ludo_state       = private.ludo_drop(g.ludo_state, p_user),
        updated_at       = clock_timestamp()
    where room_id = p_room;
end $$;


-- ------------------------------------------------------------
-- 5. ROOM ACTIONS (called from the browser)
-- ------------------------------------------------------------
create or replace function public.create_room()
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_abc text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';     -- no 0/O or 1/I mix-ups
  v_code text; v_room uuid;
begin
  if v_uid is null then raise exception 'Please log in first'; end if;
  if not exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'Your profile is missing. Please register again';
  end if;

  -- tidy up rooms nobody has used for a day
  delete from public.rooms r
   where r.created_at < now() - interval '1 day'
     and not exists (select 1 from public.room_players p
                     where p.room_id = r.id and p.last_seen > now() - interval '1 day');

  loop
    select string_agg(substr(v_abc, 1 + floor(random() * length(v_abc))::int, 1), '')
      into v_code from generate_series(1, 6);
    insert into public.rooms (room_code, host_id) values (v_code, v_uid)
      on conflict (room_code) do nothing returning id into v_room;
    exit when v_room is not null;
  end loop;

  insert into public.room_players (room_id, user_id) values (v_room, v_uid);
  insert into public.game_state (room_id, music_state)
    values (v_room, '{"index":0,"playing":false,"position":0,"at":0}');
  return v_code;
end $$;

create or replace function public.join_room(p_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); r public.rooms; s jsonb; idx int;
begin
  if v_uid is null then raise exception 'Please log in first'; end if;
  select * into r from public.rooms where room_code = upper(btrim(p_code)) for update;
  if not found then raise exception 'No room found with that code'; end if;
  if v_uid = any (r.removed_ids) then raise exception 'The host removed you from this room'; end if;

  if exists (select 1 from public.room_players where room_id = r.id and user_id = v_uid) then
    update public.room_players set last_seen = now(), is_muted = true
      where room_id = r.id and user_id = v_uid;
    return r.id;
  end if;

  if (select count(*) from public.room_players where room_id = r.id) >= 10 then
    raise exception 'This room is full (10 players)';
  end if;
  insert into public.room_players (room_id, user_id) values (r.id, v_uid);

  -- came back in the middle of a Ludo match: give the seat back
  select ludo_state into s from public.game_state where room_id = r.id;
  if s->>'status' = 'playing' then
    select (o - 1)::int into idx from jsonb_array_elements(s->'players') with ordinality e(p, o)
      where p->>'id' = v_uid::text;
    if idx is not null then
      perform private.save_ludo(r.id, jsonb_set(s, array['players', idx::text, 'left'], 'false'));
      update public.room_players set is_ludo_player = true where room_id = r.id and user_id = v_uid;
    end if;
  end if;
  return r.id;
end $$;

create or replace function public.leave_room(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_room(p_room);
  perform private.remove_player(p_room, auth.uid());
end $$;

create or replace function public.kick_player(p_room uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_room(p_room, true);
  if p_user = auth.uid() then raise exception 'You cannot remove yourself'; end if;
  if not exists (select 1 from public.room_players where room_id = p_room and user_id = p_user) then
    raise exception 'That player already left';
  end if;
  update public.rooms set removed_ids = array_append(removed_ids, p_user) where id = p_room;
  perform private.remove_player(p_room, p_user);
end $$;

-- Every browser calls this every 20 seconds. Anyone silent for 90 seconds is dropped.
create or replace function public.heartbeat(p_room uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_gone uuid;
begin
  perform 1 from public.rooms where id = p_room for update;
  update public.room_players set last_seen = now() where room_id = p_room and user_id = auth.uid();
  if not found then return '{"member":false}'::jsonb; end if;

  for v_gone in select user_id from public.room_players
                where room_id = p_room and last_seen < now() - interval '90 seconds' loop
    perform private.remove_player(p_room, v_gone);
  end loop;
  return jsonb_build_object('member', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000));
end $$;

create or replace function public.set_muted(p_room uuid, p_muted boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_room(p_room);
  update public.room_players set is_muted = p_muted where room_id = p_room and user_id = auth.uid();
end $$;

-- Host picks what the room is playing
create or replace function public.start_game(p_room uuid, p_game text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_room(p_room, true);
  if p_game is null or p_game not in ('truth_dare', 'ludo') then raise exception 'Unknown game'; end if;
  update public.rooms set active_game = p_game where id = p_room;
  if p_game = 'truth_dare' then
    update public.game_state
      set truth_dare_state = private.td_new_turn(null, auth.uid()), updated_at = clock_timestamp()
      where room_id = p_room;
  else
    update public.game_state
      set ludo_state = coalesce(ludo_state, '{"status":"lobby"}'::jsonb), updated_at = clock_timestamp()
      where room_id = p_room;
  end if;
end $$;


-- ------------------------------------------------------------
-- 6. TRUTH & DARE ACTIONS
--    The database picks the question number, so everyone sees the same one.
-- ------------------------------------------------------------
create or replace function public.td_choose(p_room uuid, p_type text, p_count int)
returns void language plpgsql security definer set search_path = '' as $$
declare s jsonb; v_used jsonb; v_idx int; n int := least(greatest(coalesce(p_count, 1), 1), 500);
begin
  perform private.lock_room(p_room);
  select truth_dare_state into s from public.game_state where room_id = p_room;
  if s is null then raise exception 'The host has not started the game yet'; end if;
  if p_type is null or p_type not in ('truth', 'dare') then raise exception 'Choose truth or dare'; end if;
  if s->>'current' is distinct from auth.uid()::text then raise exception 'It is not your turn'; end if;
  if s->>'phase' <> 'choose' then raise exception 'You already chose'; end if;

  v_used := s->'used'->p_type;
  select i into v_idx from generate_series(0, n - 1) i
    where not v_used @> to_jsonb(i) order by random() limit 1;
  if v_idx is null then                     -- every question was used: start over
    v_used := '[]'::jsonb;
    v_idx  := floor(random() * n)::int;
  end if;

  s := jsonb_set(s, array['used', p_type], v_used || to_jsonb(v_idx));
  s := s || jsonb_build_object('phase', 'result', 'type', p_type, 'index', v_idx);
  update public.game_state set truth_dare_state = s, updated_at = clock_timestamp() where room_id = p_room;
end $$;

create or replace function public.td_next(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rooms; s jsonb;
begin
  r := private.lock_room(p_room);
  select truth_dare_state into s from public.game_state where room_id = p_room;
  if s is null then raise exception 'The host has not started the game yet'; end if;
  if auth.uid()::text is distinct from s->>'current' and auth.uid() is distinct from r.host_id then
    raise exception 'Only the current player or the host can continue';
  end if;
  s := private.td_new_turn(s, private.next_player(p_room, (s->>'current')::uuid));
  update public.game_state set truth_dare_state = s, updated_at = clock_timestamp() where room_id = p_room;
end $$;


-- ------------------------------------------------------------
-- 7. LUDO ACTIONS
--    Dice, moves, captures and the winner are all decided here.
-- ------------------------------------------------------------
create or replace function public.ludo_seat(p_room uuid, p_sit boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare s jsonb;
begin
  perform private.lock_room(p_room);
  select ludo_state into s from public.game_state where room_id = p_room;
  if p_sit then
    if s->>'status' is distinct from 'lobby' then raise exception 'Wait for the next match to join'; end if;
    if (select count(*) from public.room_players
        where room_id = p_room and is_ludo_player and user_id <> auth.uid()) >= 4 then
      raise exception 'All 4 Ludo seats are taken';
    end if;
  else
    perform private.save_ludo(p_room, private.ludo_drop(s, auth.uid()));
  end if;
  update public.room_players set is_ludo_player = coalesce(p_sit, false)
    where room_id = p_room and user_id = auth.uid();
end $$;

create or replace function public.ludo_start(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s jsonb; v_players jsonb; n int;
begin
  perform private.lock_room(p_room, true);
  select ludo_state into s from public.game_state where room_id = p_room;
  if s->>'status' is distinct from 'lobby' then raise exception 'A match is already running'; end if;

  select count(*) into n from public.room_players where room_id = p_room and is_ludo_player;
  if n < 2 then raise exception 'Ludo needs at least 2 players'; end if;
  if n > 4 then raise exception 'Ludo allows at most 4 players'; end if;

  select jsonb_agg(jsonb_build_object(
           'id', q.user_id, 'name', q.username, 'left', false, 'tokens', '[-1,-1,-1,-1]'::jsonb,
           'color', case when n = 2 then (q.rn - 1) * 2 else q.rn - 1 end) order by q.rn)
    into v_players
    from (select rp.user_id, p.username, row_number() over (order by rp.joined_at) rn
          from public.room_players rp join public.profiles p on p.id = rp.user_id
          where rp.room_id = p_room and rp.is_ludo_player) q;

  perform private.save_ludo(p_room, jsonb_build_object(
    'status', 'playing', 'players', v_players, 'turn', floor(random() * n)::int, 'phase', 'roll',
    'dice', null, 'sixes', 0, 'movable', '[]'::jsonb, 'winner', null, 'seq', 1, 'last', null));
end $$;

create or replace function private.ludo_my_turn(p_room uuid, p_phase text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s jsonb;
begin
  perform private.lock_room(p_room);
  select ludo_state into s from public.game_state where room_id = p_room;
  if s->>'status' is distinct from 'playing' then raise exception 'No Ludo match is running'; end if;
  if s->'players'->(s->>'turn')::int->>'id' is distinct from auth.uid()::text then
    raise exception 'It is not your turn';
  end if;
  if s->>'phase' <> p_phase then
    raise exception '%', case p_phase when 'roll' then 'Move a token first' else 'Roll the dice first' end;
  end if;
  return s;
end $$;

create or replace function public.ludo_roll(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s jsonb := private.ludo_my_turn(p_room, 'roll');
  t int := (s->>'turn')::int;
  d int := floor(random() * 6)::int + 1;
  v_sixes int; v_moves jsonb; v_note text;
begin
  v_sixes := case when d = 6 then (s->>'sixes')::int + 1 else 0 end;
  v_moves := private.ludo_movable(s->'players'->t->'tokens', d);

  if v_sixes = 3 then
    v_note := 'three_sixes';
    s := private.ludo_next(s);
  elsif jsonb_array_length(v_moves) = 0 then
    v_note := 'no_move';
    if d = 6 then s := s || jsonb_build_object('sixes', v_sixes);   -- a six still rolls again
    else s := private.ludo_next(s); end if;
  else
    s := s || jsonb_build_object('phase', 'move', 'dice', d, 'sixes', v_sixes, 'movable', v_moves);
  end if;

  perform private.save_ludo(p_room, s || jsonb_build_object(
    'seq', (s->>'seq')::int + 1,
    'last', jsonb_build_object('type', 'roll', 'player', t, 'dice', d, 'note', v_note)));
end $$;

create or replace function public.ludo_move(p_room uuid, p_token int)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s jsonb := private.ludo_my_turn(p_room, 'move');
  t int := (s->>'turn')::int;
  d int := (s->>'dice')::int;
  v_safe int[] := array[0, 8, 13, 21, 26, 34, 39, 47];
  v_from int; v_to int; v_square int; v_pos int; v_other jsonb; v_captured jsonb := '[]'; v_note text;
begin
  if p_token is null or not (s->'movable') @> to_jsonb(p_token) then
    raise exception 'That token cannot move';
  end if;
  v_from := (s->'players'->t->'tokens'->>p_token)::int;
  v_to   := case when v_from = -1 then 0 else v_from + d end;
  s := jsonb_set(s, array['players', t::text, 'tokens', p_token::text], to_jsonb(v_to));

  if v_to <= 50 then
    v_square := ((s->'players'->t->>'color')::int * 13 + v_to) % 52;
    if not v_square = any (v_safe) then
      for i in 0 .. jsonb_array_length(s->'players') - 1 loop
        v_other := s->'players'->i;
        continue when i = t or (v_other->>'left')::boolean;
        for k in 0 .. 3 loop
          v_pos := (v_other->'tokens'->>k)::int;
          if v_pos between 0 and 50 and ((v_other->>'color')::int * 13 + v_pos) % 52 = v_square then
            s := jsonb_set(s, array['players', i::text, 'tokens', k::text], '-1');
            v_captured := v_captured || jsonb_build_object('player', i, 'token', k);
          end if;
        end loop;
      end loop;
    end if;
  end if;

  if s->'players'->t->'tokens' = '[56,56,56,56]'::jsonb then
    v_note := 'win';
    s := s || jsonb_build_object('status', 'finished', 'winner', t, 'movable', '[]'::jsonb);
  elsif d = 6 or v_to = 56 or jsonb_array_length(v_captured) > 0 then
    v_note := 'again';
    s := s || jsonb_build_object('phase', 'roll', 'dice', null, 'movable', '[]'::jsonb);
  else
    s := private.ludo_next(s);
  end if;

  perform private.save_ludo(p_room, s || jsonb_build_object(
    'seq', (s->>'seq')::int + 1,
    'last', jsonb_build_object('type', 'move', 'player', t, 'token', p_token, 'dice', d,
                               'from', v_from, 'to', v_to, 'captured', v_captured, 'note', v_note)));
end $$;

-- Host tools: skip someone who is away, or go back to the seat list
create or replace function public.ludo_skip(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s jsonb;
begin
  perform private.lock_room(p_room, true);
  select ludo_state into s from public.game_state where room_id = p_room;
  if s->>'status' is distinct from 'playing' then raise exception 'No Ludo match is running'; end if;
  perform private.save_ludo(p_room, private.ludo_next(s) || jsonb_build_object(
    'seq', (s->>'seq')::int + 1,
    'last', jsonb_build_object('type', 'skip', 'player', (s->>'turn')::int)));
end $$;

create or replace function public.ludo_restart(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_room(p_room, true);
  perform private.save_ludo(p_room, '{"status":"lobby"}'::jsonb);
end $$;


-- ------------------------------------------------------------
-- 8. MUSIC (host only). Only the position is shared, never the audio.
-- ------------------------------------------------------------
create or replace function public.music_set(p_room uuid, p_index int, p_playing boolean, p_position double precision)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_room(p_room, true);
  update public.game_state set music_state = jsonb_build_object(
      'index',    least(greatest(coalesce(p_index, 0), 0), 500),
      'playing',  coalesce(p_playing, false),
      'position', least(greatest(coalesce(p_position, 0), 0), 36000),
      'at',       floor(extract(epoch from clock_timestamp()) * 1000)),
    updated_at = clock_timestamp()
  where room_id = p_room;
end $$;


-- ------------------------------------------------------------
-- 9. PERMISSIONS + ROW LEVEL SECURITY
-- ------------------------------------------------------------
alter table public.profiles     enable row level security;
alter table public.rooms        enable row level security;
alter table public.room_players enable row level security;
alter table public.messages     enable row level security;
alter table public.game_state   enable row level security;

revoke all on public.profiles, public.rooms, public.room_players, public.messages, public.game_state
  from anon, authenticated;
grant select on public.profiles, public.rooms, public.room_players, public.messages, public.game_state
  to authenticated;
grant insert (room_id, message) on public.messages to authenticated;   -- user_id is filled in by the database

drop policy if exists "logged in users can see usernames" on public.profiles;
create policy "logged in users can see usernames" on public.profiles
  for select to authenticated using (true);

drop policy if exists "members can see their room" on public.rooms;
create policy "members can see their room" on public.rooms
  for select to authenticated using (private.is_member(id));

drop policy if exists "members can see players" on public.room_players;
create policy "members can see players" on public.room_players
  for select to authenticated using (private.is_member(room_id));

drop policy if exists "members can read chat" on public.messages;
create policy "members can read chat" on public.messages
  for select to authenticated using (private.is_member(room_id));

drop policy if exists "members can send chat as themselves" on public.messages;
create policy "members can send chat as themselves" on public.messages
  for insert to authenticated with check (user_id = auth.uid() and private.is_member(room_id));

drop policy if exists "members can see game state" on public.game_state;
create policy "members can see game state" on public.game_state
  for select to authenticated using (private.is_member(room_id));

-- Functions: nobody can run anything unless it is listed here
revoke all on all functions in schema private from public, anon, authenticated;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_member(uuid), private.is_topic_member(text) to authenticated;

revoke all on function
  public.username_available(text), public.create_room(), public.join_room(text), public.leave_room(uuid),
  public.kick_player(uuid, uuid), public.heartbeat(uuid), public.set_muted(uuid, boolean),
  public.start_game(uuid, text), public.td_choose(uuid, text, int), public.td_next(uuid),
  public.ludo_seat(uuid, boolean), public.ludo_start(uuid), public.ludo_roll(uuid),
  public.ludo_move(uuid, int), public.ludo_skip(uuid), public.ludo_restart(uuid),
  public.music_set(uuid, int, boolean, double precision)
from public, anon;

grant execute on function public.username_available(text) to anon, authenticated;
grant execute on function
  public.create_room(), public.join_room(text), public.leave_room(uuid),
  public.kick_player(uuid, uuid), public.heartbeat(uuid), public.set_muted(uuid, boolean),
  public.start_game(uuid, text), public.td_choose(uuid, text, int), public.td_next(uuid),
  public.ludo_seat(uuid, boolean), public.ludo_start(uuid), public.ludo_roll(uuid),
  public.ludo_move(uuid, int), public.ludo_skip(uuid), public.ludo_restart(uuid),
  public.music_set(uuid, int, boolean, double precision)
to authenticated;


-- ------------------------------------------------------------
-- 10. REALTIME
-- ------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['rooms', 'room_players', 'messages', 'game_state'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Voice signals and online status use the private channel "room:<room id>".
-- Only members of that room may listen or send on it.
drop policy if exists "bebbo members can listen" on realtime.messages;
create policy "bebbo members can listen" on realtime.messages
  for select to authenticated using (private.is_topic_member((select realtime.topic())));

drop policy if exists "bebbo members can send" on realtime.messages;
create policy "bebbo members can send" on realtime.messages
  for insert to authenticated with check (private.is_topic_member((select realtime.topic())));


-- Accounts that existed before this script was run get a profile too
insert into public.profiles (id, username)
select id, 'player_' || left(replace(id::text, '-', ''), 10) from auth.users
on conflict do nothing;
