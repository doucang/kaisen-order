import type { Lang } from "@/core/types";

const D = {
  testMode: { zh: "测试模式：付款是模拟的，不会真的扣钱。", en: "Test mode: payments are simulated and no money is taken." },
  heroSub: { zh: "日本直送鲜鱼，当天现切，自取或配送", en: "Fish flown in from Japan, cut to order, for pickup or delivery" },
  galleryLabel: { zh: "到货实拍", en: "Photos of recent arrivals" },
  today: { zh: "今天就要", en: "Today" },
  todaySub: { zh: "现有的货，今天自取或配送", en: "From what we have in today, for pickup or delivery" },
  preorder: { zh: "预订本批到货", en: "Pre-order this arrival" },
  preorderSub: { zh: "到货日 {date}，{cutoff} 截单", en: "Arrives {date}, order by {cutoff}" },
  noBatch: { zh: "现在没有开放预订的批次。", en: "No arrival is open for pre-order right now." },
  sdPaused: { zh: "今天暂停接当天单，可以预订下一批。", en: "Same-day orders are paused today. You can still pre-order." },
  sdClosed: { zh: "当天单的接单时间是 {open} 到 {close}。", en: "Same-day orders are taken from {open} to {close}." },
  sdNoSlots: { zh: "今天的时段已经排满或来不及了。", en: "Today's time slots are full or too close." },
  left: { zh: "剩 {n} 份", en: "{n} left" },
  soldOut: { zh: "已订完", en: "Sold out" },
  add: { zh: "加入", en: "Add" },
  addN: { zh: "加入 {n} 份", en: "Add {n}" },
  qty: { zh: "数量", en: "Quantity" },
  qtyMax: { zh: "{name}最多只能订 {n} 份", en: "You can order at most {n} of {name}" },
  countN: { zh: "{n} 份", en: "{n} items" },
  count1: { zh: "1 份", en: "1 item" },
  withOptions: { zh: "加选项再点", en: "Add with options" },
  remove: { zh: "删除", en: "Remove" },
  close: { zh: "关闭", en: "Close" },
  needSlot: { zh: "请选一个时段。现在没有可选的时段时，可以换自取或配送，或者换一天。", en: "Please choose a time slot. If none is open, try the other way of getting it or another day." },
  needName: { zh: "请填姓名。", en: "Please enter your name." },
  needPhone: { zh: "请填手机号。", en: "Please enter your mobile number." },
  needAddress: { zh: "请填配送地址。", en: "Please enter the delivery address." },
  needPostcode: { zh: "请填 5 位邮编。", en: "Please enter the 5-digit postcode." },
  needMin: { zh: "配送订单满 {amt} 起送，请再加一些，或者改成自取。", en: "Delivery starts from {amt}. Add more, or switch to pickup." },
  cat_bowl: { zh: "盖饭", en: "Rice bowls" },
  cat_box: { zh: "刺身盒", en: "Sashimi boxes" },
  cat_limited: { zh: "本批限量", en: "This arrival only" },
  cat_main: { zh: "其他", en: "More" },
  cat_addon: { zh: "加购", en: "Add-ons" },
  staffLogin: { zh: "店员登录", en: "Staff sign-in" },
  choose: { zh: "选择", en: "Choose" },
  cart: { zh: "购物车", en: "Your order" },
  cartEmpty: { zh: "还没有选东西。", en: "Nothing selected yet." },
  viewCart: { zh: "去结账", en: "Checkout" },
  how: { zh: "怎么拿", en: "How to get it" },
  pickup: { zh: "到店自取", en: "Pickup" },
  delivery: { zh: "配送", en: "Delivery" },
  date: { zh: "日期", en: "Date" },
  slot: { zh: "时段", en: "Time slot" },
  slotFull: { zh: "已满", en: "full" },
  slotLate: { zh: "来不及了", en: "too late today" },
  name: { zh: "姓名", en: "Name" },
  phone: { zh: "手机号", en: "Mobile number" },
  address: { zh: "配送地址", en: "Delivery address" },
  postcode: { zh: "邮编", en: "Postcode" },
  addrPlaceholder: { zh: "输入小区、大楼或街道名，从列表里选", en: "Type a building or street, then pick from the list" },
  addrHere: { zh: "用我现在的位置", en: "Use my current location" },
  addrLocating: { zh: "正在定位…", en: "Finding you…" },
  addrLocateFail: { zh: "拿不到你的位置，请直接输入地址。", en: "Could not get your location. Please type the address." },
  addrLocated: { zh: "已定位。图钉不在门口的话，拖动它或点一下地图来调整。", en: "Located. If the pin is not at your door, drag it or tap the map." },
  addrPickHint: { zh: "从列表里选一个地址，司机就能直接导航到门口。", en: "Pick an address from the list so the driver can navigate straight to you." },
  addrDetail: { zh: "门牌、楼层、单位", en: "Unit, floor, block" },
  addrDetailPh: { zh: "例如 B 座 12-3，到了请保安通报", en: "e.g. Block B 12-3, tell the guard on arrival" },
  note: { zh: "备注（可不填）", en: "Note (optional)" },
  payHow: { zh: "怎么付", en: "Payment" },
  payOnline: { zh: "现在线上付款", en: "Pay online now" },
  payOnlineSub: { zh: "付款成功后立刻订上。", en: "Your order is secured as soon as payment succeeds." },
  payCash: { zh: "到时付现金", en: "Pay cash later" },
  payCashSub: { zh: "店员联系你确认后才算订上，名额在确认前不保留。", en: "Staff will contact you to confirm. Nothing is held for you until then." },
  subtotal: { zh: "小计", en: "Subtotal" },
  deliveryFee: { zh: "运费", en: "Delivery fee" },
  free: { zh: "免运费", en: "Free" },
  total: { zh: "合计", en: "Total" },
  freeMore: { zh: "再买 {amt} 免运费", en: "{amt} more for free delivery" },
  zoneNone: { zh: "这个邮编暂时不在配送范围，可以改成到店自取。", en: "We do not deliver to this postcode yet. Pickup is available." },
  zoneIs: { zh: "配送区：{zone}", en: "Delivery zone: {zone}" },
  minDelivery: { zh: "配送订单满 {amt} 起送。", en: "Delivery orders start from {amt}." },
  cashCap: { zh: "配送订单超过 {amt} 需要线上付款。", en: "Delivery orders over {amt} must be paid online." },
  ruleFail: { zh: "送不到时：司机会打电话并等 10 分钟，仍联系不上会带回店里冷藏，当天可到店自取，不取不退款。", en: "If we cannot reach you: the driver calls and waits 10 minutes, then returns the order to the store, where it is kept chilled for pickup the same day. Uncollected orders are not refunded." },
  placeOnline: { zh: "去付款 {amt}", en: "Pay {amt}" },
  placeCash: { zh: "提交订单 {amt}", en: "Place order {amt}" },
  sending: { zh: "提交中…", en: "Sending…" },
  order: { zh: "订单", en: "Order" },
  keepLink: { zh: "这个页面就是你的订单凭证，取货或收货时出示。可以收藏或截图。", en: "This page is your proof of order. Show it at pickup or delivery; bookmark or screenshot it." },
  items: { zh: "内容", en: "Items" },
  paid: { zh: "已付", en: "Paid" },
  refunded: { zh: "已退款", en: "Refunded" },
  toPay: { zh: "待付", en: "To pay" },
  payNow: { zh: "去付款", en: "Pay now" },
  payRetry: { zh: "上次没付成，重新付款", en: "Payment did not go through. Try again" },
  holdUntil: { zh: "名额为你保留到 {time}，过时会自动取消。", en: "Your items are held until {time}, then released automatically." },
  askStore: { zh: "WhatsApp 联系店里", en: "Message the store on WhatsApp" },
  orderAgain: { zh: "照这单再订一次", en: "Order the same again" },
  back: { zh: "返回菜单", en: "Back to menu" },
  st_pending_payment: { zh: "等待付款", en: "Waiting for payment" },
  st_pending_confirm: { zh: "等店员确认", en: "Waiting for the store to confirm" },
  st_confirmed: { zh: "已订上", en: "Confirmed" },
  st_ready: { zh: "已备好", en: "Ready" },
  st_out_for_delivery: { zh: "配送中", en: "Out for delivery" },
  st_completed: { zh: "已完成", en: "Completed" },
  st_cancelled: { zh: "已取消", en: "Cancelled" },
  st_expired: { zh: "超时未付，已取消", en: "Expired, not paid" },
  st_refund_due: { zh: "已付款但已订完，店里会退款给你", en: "Paid after selling out; the store will refund you" },
  e_sold_out: { zh: "有商品刚被订完，请调整数量。", en: "Something just sold out. Please adjust your order." },
  e_slot_full: { zh: "这个时段刚排满，请换一个时段。", en: "That time slot just filled up. Please pick another." },
  e_slot_too_soon: { zh: "这个时段来不及了，请换一个。", en: "That time slot is too soon. Please pick another." },
  e_past_cutoff: { zh: "这一批已经截单。", en: "Ordering for this arrival has closed." },
  e_batch_closed: { zh: "这一批已经截单。", en: "Ordering for this arrival has closed." },
  e_paused: { zh: "今天暂停接当天单。", en: "Same-day orders are paused today." },
  e_closed: { zh: "现在不在当天单的接单时间。", en: "Same-day ordering is closed right now." },
  e_no_zone: { zh: "这个邮编不在配送范围。", en: "We do not deliver to this postcode." },
  e_below_delivery_min: { zh: "没到配送起送金额。", en: "Below the minimum for delivery." },
  e_cash_cap: { zh: "这个金额的配送订单需要线上付款。", en: "Delivery orders of this size must be paid online." },
  e_name_required: { zh: "请填姓名。", en: "Please enter your name." },
  e_phone_invalid: { zh: "手机号看起来不对。", en: "That mobile number does not look right." },
  e_address_required: { zh: "请填配送地址。", en: "Please enter the delivery address." },
  e_payment_unavailable: { zh: "付款暂时开不了，请稍后再试，或改选现金。", en: "Payment could not be started. Try again shortly or choose cash." },
  e_not_available: { zh: "有商品已经下架，请刷新页面。", en: "An item is no longer available. Please refresh." },
  e_other: { zh: "没提交成功，请再试一次。", en: "That did not go through. Please try again." },
} as const;

export type Key = keyof typeof D;

export function tr(lang: Lang) {
  return (key: Key, vars: Record<string, string | number> = {}): string =>
    D[key][lang].replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

export function errorText(lang: Lang, code: string): string {
  const key = ("e_" + code) as Key;
  return (D[key] ?? D.e_other)[lang];
}

export const pick = (lang: Lang, zh: string, en: string) => (lang === "en" && en ? en : zh);

/** "12月24日 周四" / "Thu 24 Dec" for a YYYY-MM-DD date. */
export function fmtDate(lang: Lang, date: string): string {
  const d = new Date(date + "T00:00:00Z");
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-GB", { timeZone: "UTC", month: "short", day: "numeric", weekday: "short" }).format(d);
}
export function fmtDateTime(lang: Lang, at: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-GB", {
    timeZone, month: "short", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(at));
}
export function fmtTime(at: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
}
