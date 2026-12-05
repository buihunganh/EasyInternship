-- University profile fields shown on the public university page (/pages/university/?id=) for every university,
-- replacing the HCMUT-only showcase text of the design: an introduction, the main campus address and the founding year.
alter table public.universities
  add column description  text check (char_length(description) <= 4000),
  add column address      text check (char_length(address) <= 300),
  add column founded_year smallint check (founded_year between 1800 and 2100);
