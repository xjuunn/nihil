import type { ChatError } from '@nihil/domain'

export function formatChatError(error: ChatError): string {
  switch (error.code) {
    case 'relay-failed':
      return '无法连接信令中继，请检查网络后刷新重试'
    case 'peer-connect-failed':
      return '与对方的点对点连接失败，可能受网络限制'
    case 'identity-failed':
      return '当前浏览器无法建立安全身份，请更换浏览器后重试'
    case 'room-full':
      return '房间人数已满'
    case 'decrypt-failed':
      return '消息解密失败，请确认房间密码'
    case 'encryption-failed':
      return '消息加密失败，请重试'
    case 'password-required':
      return '需要房间密码'
    case 'invalid-room':
      return '房间信息无效'
    case 'join-failed':
      return '无法加入房间，请刷新重试'
    case 'send-failed':
      return '消息发送失败，请重试'
    default:
      return '连接出现异常，请刷新重试'
  }
}
