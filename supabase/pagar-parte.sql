-- Pagar só uma parte da mesa (ex.: 1 coxinha + 1 refri de quem já vai embora).
-- A parte vira um pedido próprio, já pago (cai no caixa e no histórico na hora),
-- e a mesa continua aberta só com o que falta. O estoque não mexe: os itens só mudam de conta.
alter table public.orders add column if not exists parent_id uuid references public.orders(id) on delete set null;
alter table public.orders add column if not exists paid_parts jsonb not null default '[]'::jsonb;
create index if not exists orders_parent_idx on public.orders(parent_id) where parent_id is not null;

create or replace function public.pay_order_part(p_order uuid, p_items jsonb, p_payments jsonb, p_customer uuid default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare
  o public.orders; it jsonb; q int; v_have int; v_pid uuid; oi public.order_items; take int;
  v_new uuid; v_code int; v_sub numeric := 0; v_rest numeric; v_sess uuid;
begin
  if not public.is_admin() then raise exception 'SOMENTE_ADMIN'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'PEDIDO_NAO_ENCONTRADO'; end if;
  if o.status = 'cancelado' then raise exception 'PEDIDO_CANCELADO'; end if;
  if o.payment_status <> 'pendente' then raise exception 'PEDIDO_JA_PAGO'; end if;
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) = 0 then raise exception 'CARRINHO_VAZIO'; end if;
  select id into v_sess from public.cash_sessions where status = 'aberto';

  insert into public.orders(channel, customer_id, customer_name, customer_phone, fulfillment, payment_method, status, table_no, parent_id, cash_session_id)
  values ('balcao', o.customer_id, left(o.customer_name || ' · parte', 120), o.customer_phone, 'balcao',
          coalesce(p_payments->0->>'method', 'dinheiro'), 'entregue', o.table_no, o.id, v_sess)
  returning id, code into v_new, v_code;

  for it in select * from jsonb_array_elements(p_items) loop
    q := (it->>'qty')::int; v_pid := (it->>'product_id')::uuid;
    if q is null or q <= 0 or q > 1000 then raise exception 'QUANTIDADE_INVALIDA'; end if;
    select coalesce(sum(qty), 0) into v_have from public.order_items where order_id = o.id and product_id = v_pid;
    if v_have < q then raise exception 'QUANTIDADE_INVALIDA'; end if;
    for oi in select * from public.order_items where order_id = o.id and product_id = v_pid order by qty loop
      exit when q = 0;
      take := least(q, oi.qty);
      insert into public.order_items(order_id, product_id, name, unit_price, unit_cost, qty, total)
      values (v_new, oi.product_id, oi.name, oi.unit_price, oi.unit_cost, take, oi.unit_price * take);
      v_sub := v_sub + oi.unit_price * take;
      if take = oi.qty then delete from public.order_items where id = oi.id;
      else update public.order_items set qty = qty - take, total = unit_price * (qty - take) where id = oi.id; end if;
      q := q - take;
    end loop;
  end loop;

  select coalesce(sum(total), 0) into v_rest from public.order_items where order_id = o.id;
  if v_rest <= 0 then raise exception 'USE_FECHAR_CONTA'; end if;

  update public.orders set subtotal = v_sub, total = v_sub where id = v_new;
  update public.orders set subtotal = v_rest, total = greatest(0, v_rest + delivery_fee - least(discount, v_rest)),
    paid_parts = coalesce(paid_parts, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'order_id', v_new, 'code', v_code, 'total', v_sub, 'at', now(), 'payments', p_payments, 'items', p_items)),
    updated_at = now()
  where id = o.id;

  perform public.pay_order_split(v_new, p_payments, p_customer);
  return jsonb_build_object('id', v_new, 'code', v_code, 'total', v_sub, 'rest', (select total from public.orders where id = o.id));
end $function$;

revoke all on function public.pay_order_part(uuid, jsonb, jsonb, uuid) from public, anon;
grant execute on function public.pay_order_part(uuid, jsonb, jsonb, uuid) to authenticated;
