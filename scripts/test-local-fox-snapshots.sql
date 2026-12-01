-- Run only against the verified isolated local database. All changes roll back.
begin;
do $$
declare a uuid; b uuid; c uuid; n integer; chosen date;
begin
  if exists(select 1 from public.fox_lead_daily_snapshots where snapshot_date in ('2089-01-01','2089-01-02')) then
    raise exception 'Test dates already contain data';
  end if;
  perform pg_advisory_xact_lock(hashtext('nave:fox:full-report'));
  insert into public.fox_import_runs(snapshot_date,period_start,period_end,source_file_name,source_file_sha256,received_rows,stored_rows,summary,created_at)
  values('2089-01-01','2089-01-01','2089-01-01','synthetic',repeat('a',64),2,2,'{"via":"full_report"}',clock_timestamp()) returning id into a;
  insert into public.fox_lead_daily_snapshots(snapshot_date,fox_lead_id,import_run_id) values('2089-01-01','TEST-A',a),('2089-01-01','TEST-B',a);
  delete from public.fox_lead_daily_snapshots where snapshot_date='2089-01-01';
  insert into public.fox_import_runs(snapshot_date,period_start,period_end,source_file_name,source_file_sha256,received_rows,stored_rows,summary,created_at)
  values('2089-01-01','2089-01-01','2089-01-01','synthetic',repeat('b',64),1,1,'{"via":"full_report"}',clock_timestamp()) returning id into b;
  insert into public.fox_lead_daily_snapshots(snapshot_date,fox_lead_id,import_run_id) values('2089-01-01','TEST-B',b);
  select count(*) into n from public.fox_lead_daily_snapshots where snapshot_date='2089-01-01';
  if n<>1 then raise exception 'Same-day replacement failed'; end if;
  insert into public.fox_import_runs(snapshot_date,period_start,period_end,source_file_name,source_file_sha256,received_rows,stored_rows,summary,created_at)
  values('2089-01-02','2089-01-02','2089-01-02','synthetic',repeat('c',64),1,1,'{"via":"full_report"}',clock_timestamp()) returning id into c;
  insert into public.fox_lead_daily_snapshots(snapshot_date,fox_lead_id,import_run_id) values('2089-01-02','TEST-C',c);
  select snapshot_date into chosen from public.fox_import_runs where status='completed' and summary->>'via'='full_report' order by created_at desc,id desc limit 1;
  if chosen <> '2089-01-02' then raise exception 'Latest report selection failed'; end if;
  begin
    delete from public.fox_lead_daily_snapshots where snapshot_date='2089-01-02';
    raise exception 'synthetic failure';
  exception when raise_exception then null;
  end;
  select count(*) into n from public.fox_lead_daily_snapshots where snapshot_date='2089-01-02' and import_run_id=c;
  if n<>1 then raise exception 'Rollback did not preserve report'; end if;
  delete from public.fox_lead_daily_snapshots where snapshot_date='2089-01-01';
  insert into public.fox_import_runs(snapshot_date,period_start,period_end,source_file_name,source_file_sha256,received_rows,stored_rows,summary,created_at)
  values('2089-01-01','2089-01-01','2089-01-01','synthetic',repeat('d',64),1,1,'{"via":"full_report"}',clock_timestamp()) returning id into b;
  insert into public.fox_lead_daily_snapshots(snapshot_date,fox_lead_id,import_run_id) values('2089-01-01','TEST-B',b);
  select snapshot_date into chosen from public.fox_import_runs where status='completed' and summary->>'via'='full_report' order by created_at desc,id desc limit 1;
  if chosen <> '2089-01-01' then raise exception 'Later import with earlier date was not selected'; end if;
end $$;
rollback;
