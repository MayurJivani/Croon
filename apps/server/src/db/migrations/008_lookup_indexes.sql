-- Signing out other devices and follower counts both look rows up by these columns.
create index if not exists sessions_user on sessions (user_id);
create index if not exists follows_followee on follows (followee);
