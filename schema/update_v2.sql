-- Run this in Supabase SQL Editor to enable Reordering

alter table team_members 
add column if not exists sort_order bigint default 0;

-- Optional: Initialize sort_order with current IDs if needed
-- update team_members set sort_order = id;
