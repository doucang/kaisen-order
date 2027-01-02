import type { OrderStatus } from "@/db/schema";

export const STATUS_ZH: Record<OrderStatus, string> = {
  pending_payment: "等客人付款", pending_confirm: "现金单，待确认", confirmed: "已订上，待备货", ready: "已备好",
  out_for_delivery: "配送中", completed: "已完成", cancelled: "已取消", expired: "超时未付", refund_due: "要退款",
};
export const STATUS_TONE: Partial<Record<OrderStatus, string>> = {
  pending_confirm: "red", refund_due: "red", confirmed: "warn", ready: "ok", out_for_delivery: "ok",
};
export const CHANNEL_ZH: Record<string, string> = { preorder: "预订", sameday: "当天单", dinein: "堂食", counter: "柜台" };
export const CATEGORY_ZH: Record<string, string> = { fish: "鱼生（按重量）", shell: "虾贝（按只）", bowl: "盖饭", box: "刺身盒", limited: "本批限量", main: "其他", addon: "加购" };
export const COURIER_ZH: Record<string, string> = {
  assigning: "正在找司机", on_going: "司机正来店里取货", picked_up: "司机已取货，送往客人", completed: "司机已送达",
  canceled: "这一趟已取消", rejected: "司机接单后退单了", expired: "两小时没有司机接单，已过期", returned: "没送成，东西已回店",
};
export const VEHICLE_ZH: Record<string, string> = { MOTORCYCLE: "摩托车", CAR: "轿车", SEDAN: "轿车", MPV: "七座车", VAN: "货车" };
export const ERR_ZH: Record<string, string> = {
  sold_out: "名额或库存不够了，这张单确认不了。可以联系客人改单，或取消。",
  bad_status: "这张单的状态已经变了，请看最新状态。",
  mock_paid: "这张单是模拟付款的试单，没有真收到钱，不能叫真车。",
  bad_payqr: "要打开扫码收款，先传收款码图片，并填上收款户名。",
  unpaid: "这张单还没收钱，请用“收到现金”的按钮完成。",
  refund_exceeds_paid: "退款金额超过了已收的钱。",
  reason_required: "请写退款原因。",
  bad_amount: "金额不对。",
  no_online_payment: "这张单没有线上付款，不能原路退回。",
  refund_failed: "收款公司没有接受这笔退款，没有退成，请稍后再试。",
  bad_settings: "设置里有格式不对的地方，没有保存。时间写成 10:00，时段写成 11:00-13:00。",
  bad_product: "商品信息不对，没有保存。",
  bad_sizes: "规格没有保存：每行写一个规格，格式是“名称, 价格”，例如“300g, 120”，至少两行，名称不能重复。",
  bad_pin: "新密码要 6 到 8 位数字，没有保存。",
  pin_taken: "这个密码已经有人在用，请换一个。",
  no_pin: "这张单没有地图定位，叫不了车。请联系客人要定位，或用“不经 Lalamove 处理”。",
  not_today: "这张单的送货日不是今天，没有叫车。真要今天送，请在订单上按“叫车”，它会先问你一次。",
  courier_active: "这张单已经叫了车，不用再叫。",
  courier_no_credit: "Lalamove 钱包余额不够，没有叫成。请先充值再叫车。",
  courier_cannot_cancel: "司机接单已经超过 5 分钟，Lalamove 不让取消了。要取消请直接联系 Lalamove 客服。",
  courier_bad_phone: "Lalamove 不接受这个电话号码。请检查客人电话和设置里的店里电话。",
  courier_unavailable: "Lalamove 暂时连不上，没有成功，请稍后再试。",
  courier_some_failed: "有的单没叫成（多半是没有地图定位，或者电话不对）。请到订单页逐张看。",
  out_of_area: "Lalamove 不送这个地址。请和客人商量换地址，或者改成自取。",
  too_far: "这个地址超出了设置里的最远配送距离。",
  bad_delivery: "配送设置里有不对的地方，没有保存。坐标请照“3.1390, 101.6869”这样贴，最远距离填 1 到 100。",
  bad_image: "照片地址不对，没有保存。请用“拍照或选照片”重新传一次。",
  bad_pickup: "司机取货的地址和交货联系人都要填，地址要写到门牌。没有保存。",
  bad_batch: "批次信息不对，没有保存。到货日、截单时间和至少一个取货日期都要选。",
  no_batch: "找不到这一批。",
  batch_date_in_use: "有客人已经订了你想拿掉的那一天，日期没有改。先处理那些订单，或把那一天留着。",
  bad_staff: "店员信息不对，没有保存。名字要填。",
  staff_name_taken: "已经有同名的人了，请换个名字。",
  staff_self: "不能移除自己。要换店主，先加一位新店主，再让对方移除你。",
  backup_failed: "这次备份没有成功。请再试一次；还不行的话告诉做系统的人。",
  bad_slot: "时间没有改：不能改到已经过去的日期或今天已经结束的时段，时段要从店里设好的时段里选。",
};
