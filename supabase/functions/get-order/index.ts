import { createClient } from 'jsr:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const { orderId } = await req.json();
    if (!orderId) return json({ error: 'orderId requis' }, 400);

    const { data: order, error } = await supabase
      .from('orders')
      .select('id, order_number, status, totals, pickup_datetime, toporder, payment, items')
      .eq('id', orderId)
      .single();
    if (error || !order) return json({ error: 'Commande introuvable' }, 404);

    return json({
      orderId: order.id,
      orderNumber: order.order_number,
      status: order.status,
      totals: order.totals,
      pickupDateTime: order.pickup_datetime,
      paymentMode: order.payment?.provider === 'stripe' ? 'card' : 'pickup',
      weightEstimate: Array.isArray(order.items) && order.items.some((item) => item.soldBy === 'weight' && item.actualGrams == null),
      simulateAvailable: Deno.env.get('SIMULATE_PAYMENT') === 'true',
      toporderOrderId: order.toporder?.orderId || '',
      toporderError: order.toporder?.error || '',
    });
  } catch (err) {
    return json({ error: err.message || 'Erreur interne' }, 500);
  }
});