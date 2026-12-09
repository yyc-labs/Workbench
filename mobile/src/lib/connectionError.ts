export type ConnectionErrorView = {
  title: string
  hint: string
  /** 原始报错：只在用户展开「详细信息」时显示。 */
  detail?: string
}

/**
 * 原生层把连接失败一律标成 TLS_PINNING_FAILED，所以先按报文内容判网络可达性，再看 errorCode。
 */
export function describeConnectionError(errorCode?: string, message?: string): ConnectionErrorView {
  const raw = (message ?? '').trim()
  const detail = raw || undefined

  if (/failed to connect|timed out|timeout|after \d+ms/i.test(raw)) {
    return { title: '连不上电脑', hint: '确认电脑已开启局域网远程、与手机在同一 Wi-Fi，并且电脑没有休眠。', detail }
  }
  if (/refused|unreachable|no route/i.test(raw)) {
    return { title: '电脑端没有响应', hint: '确认电脑上的局域网远程服务仍在运行，端口没有被防火墙拦截。', detail }
  }
  if (/SPKI pinning|pinning mismatch|certificate/i.test(raw) || errorCode === 'HOST_KEY_CHANGED') {
    return { title: '电脑的安全密钥已变更', hint: '重新扫描电脑上的配对二维码即可继续。', detail }
  }
  if (raw === 'invalid_pairing_payload') {
    return { title: '配对数据无效', hint: '请粘贴电脑上「复制配对数据」得到的完整内容。' }
  }
  if (raw === 'pairing_payload_expired') {
    return { title: '配对二维码已过期', hint: '在电脑上重新生成二维码后再扫一次。' }
  }
  if (errorCode === 'AUTH_TIMEOUT') {
    return { title: '电脑没有在限时内批准', hint: '在电脑上确认这次配对后重试。', detail }
  }
  if (errorCode === 'AUTH_FAILED') {
    return { title: '这台手机已失去授权', hint: '在电脑上重新批准这台设备，或重新扫码配对。', detail }
  }
  if (errorCode === 'PROTOCOL_VIOLATION') {
    return { title: '电脑端版本不匹配', hint: '手机与电脑的远程协议不一致，请更新到同一版本。', detail }
  }
  if (/LOCAL_NETWORK_PERMISSION_DENIED/.test(raw)) {
    return { title: '缺少局域网访问权限', hint: '在系统设置中允许本应用访问本地网络后重试。', detail }
  }
  return { title: '连接失败', hint: raw || '请稍后重试。' }
}
