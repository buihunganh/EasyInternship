-- =============================================================================
-- Screening form (post-job, Google Forms style) has two question types: "Trắc nghiệm" (single_choice, 2+ options)
-- and "Trả lời ngắn" (short_text, at most 50 words). yes_no stays in the enum for questions already saved.
--   * a multiple-choice question needs at least two options;
--   * a short answer longer than 50 words is refused when the application is submitted.
-- =============================================================================

create function private.screening_questions_check()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.kind = 'single_choice' and (jsonb_typeof(new.options) <> 'array' or jsonb_array_length(new.options) < 2) then
    raise exception using message = 'Câu hỏi trắc nghiệm cần ít nhất 2 lựa chọn', errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger screening_questions_check before insert or update of kind, options on public.screening_questions
  for each row execute function private.screening_questions_check();

create function private.application_answers_check()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.screening_questions q where q.id = new.question_id and q.kind = 'short_text')
     and coalesce(array_length(regexp_split_to_array(trim(new.answer), '\s+'), 1), 0) > 50 then
    raise exception using message = 'Câu trả lời ngắn tối đa 50 từ', errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger application_answers_check before insert or update of answer on public.application_answers
  for each row execute function private.application_answers_check();
