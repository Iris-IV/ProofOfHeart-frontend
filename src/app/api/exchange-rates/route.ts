import { NextResponse, type NextRequest } from "next/server";
import { exchangeRatesSchema, hasFreshRates } from "@/lib/exchangeRates";

export const dynamic = "force-dynamic";

const TOKEN_PRICE_IDS: Record<string, string> = {
  stellar: "stellar",
  xlm: "stellar",
  usdc: "usd-coin",
  usdt: "tether",
  eur: "euro",
};

async function getExchangeRates(priceId: string) {
  const response = await fetch(
    `https://api.coingecko.com/api/v3/simple/price?ids=${priceId}&vs_currencies=usd,eur&include_last_updated_at=true`,
    { next: { revalidate: 60 }, signal: AbortSignal.timeout(5000) },
  );
  if (!response.ok) throw new Error("Quote provider unavailable");
  const body = await response.json();
  const rates = exchangeRatesSchema.parse(body?.[priceId]);
  if (!hasFreshRates(rates)) throw new Error("Quote expired");
  return rates;
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const tokenParam = (searchParams.get("token") || "xlm").toLowerCase();
    const priceId = TOKEN_PRICE_IDS[tokenParam] || "stellar";

    const rates = await getExchangeRates(priceId);
    return NextResponse.json(rates, {
      headers: { "Cache-Control": "public, max-age=60, s-maxage=60" },
    });
  } catch {
    return NextResponse.json(
      { error: "Exchange rates unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
