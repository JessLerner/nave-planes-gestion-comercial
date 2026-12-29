begin;

alter table public.presentation_draft_documents
  drop constraint presentation_draft_documents_kind_check,
  add constraint presentation_draft_documents_kind_check check (kind in (
    'dni_front', 'dni_back', 'debit_authorization', 'secured_delivery', 'payment_card',
    'email_confirmation', 'payment_receipt',
    'payment_receipt_2', 'payment_receipt_3', 'payment_receipt_4', 'payment_receipt_5', 'payment_receipt_6', 'payment_receipt_7', 'payment_receipt_8', 'payment_receipt_9', 'payment_receipt_10', 'debit_holder_front', 'debit_holder_back',
    'debit_payment_proof', 'used_car_registration', 'cash_holder_front', 'cash_holder_back'
  ));

commit;
