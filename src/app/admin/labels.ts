import type { OrderStatus } from "@/db/schema";

export const STATUS_ZH: Record<OrderStatus, string> = {
  pending_payment: "等客人付款", pending_confirm: "现金单，待确认", confirmed: "已订上，待备货", ready: "已备好",
  out_for_delivery: "配送中", completed: "已完成", cancelled: "已取消", expired: "超时未付", refund_due: "要退款",
};
export const STATUS_TONE: Partial<Record<OrderStatus, string>> = {
  pending_confirm: "red", refund_due: "red", confirmed: "warn", ready: "ok", out_for_delivery: "ok",
};
export const CHANNEL_ZH: Record<string, string> = { preorder: "预订", sameday: "当天单", dinein: "堂食", counter: "柜台" };
export const CATEGORY_ZH: Record<string, string> = { bowl: "盖饭", box: "刺身盒", limited: "本批限量", main: "其他", addon: "加购" };
export const ERR_ZH: Record<string, string> = {
  sold_out: "名额或库存不够了，这张单确认不了。可以联系客人改单，或取消。",
  bad_status: "这张单的状态已经变了，请看最新状态。",
  unpaid: "这张单还没收钱，请用“收到现金”的按钮完成。",
  refund_exceeds_paid: "退款金额超过了已收的钱。",
  reason_required: "请写退款原因。",
  bad_amount: "金额不对。",
  no_online_payment: "这张单没有线上付款，不能原路退回。",
  refund_failed: "收款公司没有接受这笔退款，没有退成，请稍后再试。",
  bad_settings: "设置里有格式不对的地方，没有保存。时间写成 10:00，时段写成 11:00-13:00。",
  bad_product: "商品信息不对，没有保存。",
  bad_pin: "新密码要 6 到 8 位数字，没有保存。",
  pin_taken: "这个密码已经有人在用，请换一个。",
  bad_batch: "批次信息不对，没有保存。到货日、截单时间和至少一个取货日期都要选。",
};
