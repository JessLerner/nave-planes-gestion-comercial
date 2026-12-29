-- A seller total uses its own revision stream, alongside legacy per-brand goals.
alter table naveplan_private.commercial_goal_revisions
  drop constraint commercial_goal_revisions_brand_check,
  add constraint commercial_goal_revisions_brand_check check (
    brand in ('Peugeot','Fiat','Renault','Leapmotor','Jeep','Citroën')
    or (brand = '__seller_total__' and kind = 'assigned_seller')
  );
