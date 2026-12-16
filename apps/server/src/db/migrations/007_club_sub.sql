-- "Sign in with Futile Club": the player's stable Club id (SSO.md). Null for accounts never linked.
alter table users add column club_sub text;
create unique index users_club_sub on users (club_sub);
