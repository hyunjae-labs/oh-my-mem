export const FREE_SHIPPING_FROM = 50;
export const SHIPPING = 4.9;

export function shipping(total) {
  return total >= FREE_SHIPPING_FROM ? 0 : SHIPPING;
}
