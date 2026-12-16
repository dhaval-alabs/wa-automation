-- 0137: each person's profile photo (16 Dec 2026).
--
-- The link to a photo the person uploaded through Mindbird's own storage
-- (wa_media_files). Set only through /api/admin/profile, which checks the file
-- belongs to this business, is a JPG, PNG or WebP image and is at most 2 MB.
-- Until this runs, names and job titles still save; a photo save answers that
-- photos switch on after a database update.
alter table wa_users add column if not exists avatar_url text;

comment on column wa_users.avatar_url is
  'Profile photo link, rebuilt from the storage record by /api/admin/profile. Null = show the first letter.';
