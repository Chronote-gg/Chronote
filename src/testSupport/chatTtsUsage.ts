import type {
  ChatTtsUsageLimitStatus,
  ChatTtsUsageReservation,
} from "../services/chatTtsUsageService";

export function chatTtsUsageAtCap(
  { allowed, limit } = { allowed: false, limit: 1000 },
): ChatTtsUsageLimitStatus {
  return {
    allowed,
    guildId: "guild-1",
    period: "2026-06",
    limit,
    used: limit,
    remaining: 0,
  };
}

export function blockedChatTtsReservation(): ChatTtsUsageReservation {
  return { ...chatTtsUsageAtCap(), reserved: false };
}

export function acceptedChatTtsReservation(): ChatTtsUsageReservation {
  return {
    allowed: true,
    reserved: true,
    guildId: "guild-1",
    period: "2026-06",
    limit: 1000,
    used: 42,
    remaining: 958,
  };
}
