import { socket } from './lib';
import type { Message } from './types';

export type ChatDeliveryResult =
  | { status: 'confirmed'; message: Message }
  | { status: 'rejected'; error: string }
  | { status: 'uncertain' };

export async function deliverChat(
  message: Message,
  roomCode: string,
): Promise<ChatDeliveryResult> {
  if (!socket.connected) {
    return { status: 'uncertain' };
  }

  try {
    const response = await socket
      .volatile
      .timeout(5000)
      .emitWithAck('chat:send', {
        id: message.id,
        text: message.text,
        roomCode,
        personId: message.personId,
      });

    if (response?.ok === false) {
      return {
        status: 'rejected',
        error: response.error || 'Message could not be sent.',
      };
    }

    const confirmed = response?.message;

    if (
      response?.ok === true &&
      confirmed?.id === message.id &&
      confirmed?.personId === message.personId &&
      confirmed?.text === message.text &&
      typeof confirmed.name === 'string' &&
      typeof confirmed.at === 'number'
    ) {
      return {
        status: 'confirmed',
        message: confirmed,
      };
    }

    return { status: 'uncertain' };
  } catch {
    return { status: 'uncertain' };
  }
}
