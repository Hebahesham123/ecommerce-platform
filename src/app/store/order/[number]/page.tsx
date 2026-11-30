import OrderClient from "./order-client";

/**
 * A server shell, purely so the tab can say which order this is.
 *
 * The page itself is a client component — it polls the order and lets the
 * shopper rate it — and `metadata` only exists on the server. The number comes
 * from the URL, so naming the tab costs no query: the order itself is still
 * fetched by the client, and still only for whoever is entitled to read it.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ number: string }>;
}) {
  const { number } = await params;
  return { title: `Order ${number}` };
}

export default function OrderPage({ params }: { params: Promise<{ number: string }> }) {
  return <OrderClient params={params} />;
}
