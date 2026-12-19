SELECT to_regclass('public.pet_run') IS NOT NULL AS installed \gset
\if :installed
SELECT status, count(*) AS browser_jobs_to_retire
  FROM pet_run
 WHERE status NOT IN ('completed','cancelled','review_required')
   AND (abilities && ARRAY['browser.browse','browser.search','browser.submitForm']
     OR state::text ~ '"browser\.(browse|search|submitForm)"')
 GROUP BY status;
\endif
