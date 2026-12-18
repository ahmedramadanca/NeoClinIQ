export type WebsiteProgram = "mcq" | "osce";
export type WebsitePurchaseType = "initial" | "extension";
export type WebsiteMcqTier = "simulator" | "executive" | "ultra" | "ultimate";

type CommerceInput = {
  sessionId: unknown;
  program: unknown;
  purchaseType: unknown;
  tier?: unknown;
  amountCents: unknown;
  currency: unknown;
  coupon?: unknown;
};

const checkoutSessionPattern = /^cs_(?:live|test)_[A-Za-z0-9]{16,255}$/;
const programs = new Set<WebsiteProgram>(["mcq", "osce"]);
const purchaseTypes = new Set<WebsitePurchaseType>(["initial", "extension"]);
const tiers = new Set<WebsiteMcqTier>(["simulator", "executive", "ultra", "ultimate"]);

const tierNames: Record<WebsiteMcqTier, string> = {
  simulator: "MCQ Simulator",
  executive: "MCQ SI Executive",
  ultra: "MCQ SI Ultra",
  ultimate: "MCQ SI Ultimate",
};

export function validWebsiteCheckoutSession(value: unknown): value is string {
  return typeof value === "string" && checkoutSessionPattern.test(value);
}

export function websiteCommerceAnalytics(input: CommerceInput, purchase: boolean) {
  if (!validWebsiteCheckoutSession(input.sessionId) ||
      typeof input.program !== "string" || !programs.has(input.program as WebsiteProgram) ||
      typeof input.purchaseType !== "string" || !purchaseTypes.has(input.purchaseType as WebsitePurchaseType) ||
      !Number.isSafeInteger(input.amountCents) || Number(input.amountCents) <= 0 ||
      typeof input.currency !== "string" || input.currency.toLowerCase() !== "cad") {
    return null;
  }

  const program = input.program as WebsiteProgram;
  const purchaseType = input.purchaseType as WebsitePurchaseType;
  let tier: WebsiteMcqTier | undefined;
  if (input.tier !== null && input.tier !== undefined) {
    if (program !== "mcq" || typeof input.tier !== "string" || !tiers.has(input.tier as WebsiteMcqTier)) {
      return null;
    }
    tier = input.tier as WebsiteMcqTier;
  }

  const value = Number(input.amountCents) / 100;
  const baseName = program === "osce" ? "SI OSCE Tutor" : tier ? tierNames[tier] : "MCQ Course";
  const itemName = purchaseType === "extension" ? `${baseName} Extension` : baseName;
  const coupon = input.coupon === "NEO15" ? "NEO15" : undefined;
  const item = {
    item_id: `neocliniq_${program}_${tier ?? "legacy"}_${purchaseType}`,
    item_name: itemName,
    affiliation: "NeoClinIQ Website",
    item_brand: "NeoClinIQ",
    item_category: "PEBC preparation",
    item_category2: program.toUpperCase(),
    item_variant: purchaseType,
    price: value,
    quantity: 1,
    ...(coupon ? { coupon } : {}),
  };

  return {
    ...(purchase ? { transaction_id: input.sessionId } : {}),
    currency: "CAD",
    value,
    ...(coupon ? { coupon } : {}),
    items: [item],
  };
}
