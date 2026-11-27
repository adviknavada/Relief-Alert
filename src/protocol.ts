// Protocol message types and an in-memory phone relay simulation.
//
// Cancel deduplication uses the alert ID plus message type.
// Only the original sender may cancel an alert.
// Expiry uses each phone's local clock; clock correction remains a TODO.
// TODO: Decide whether helper-response acknowledgements are part of this protocol.

export type MessageId = string;

const ALERT_TTL_MS = 3 * 60 * 60 * 1000;

export function generateMessageId(): MessageId {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface CreateAlertInput {
  senderId: string;
  lat: number;
  lon: number;
  emergencyType: string;
  totalResponders: number;
}

export interface CreateCancelInput {
  alert: AlertMessage;
  senderId: string;
}

export interface AlertLogEntry {
  id: MessageId;
  lat: number;
  lon: number;
  createdAt: Date;
  emergencyType: string;
  cancelledAt: Date | null;
}

interface MessageFields {
  id: MessageId;
  senderId: string;
  lat: number;
  lon: number;
  emergencyType: string;
  createdAt: Date;
  expiresAt: Date;
  hopLimit: number;
}

export type AlertMessage = MessageFields & { type: "alert" };
export type CancelMessage = MessageFields & { type: "cancel" };
export type ProtocolMessage = AlertMessage | CancelMessage;

export function createAlert(input: CreateAlertInput): AlertMessage {
  if (!Number.isInteger(input.totalResponders) || input.totalResponders < 0) {
    throw new RangeError("totalResponders must be a non-negative integer");
  }

  const createdAt = new Date();
  return {
    id: generateMessageId(),
    type: "alert",
    senderId: input.senderId,
    lat: input.lat,
    lon: input.lon,
    emergencyType: input.emergencyType,
    createdAt,
    expiresAt: new Date(createdAt.getTime() + ALERT_TTL_MS),
    hopLimit: input.totalResponders,
  };
}

export function createCancel(input: CreateCancelInput): CancelMessage {
  if (input.senderId !== input.alert.senderId) {
    throw new Error("Only the original sender may cancel an alert");
  }

  const createdAt = new Date();
  return {
    id: input.alert.id,
    type: "cancel",
    senderId: input.senderId,
    lat: input.alert.lat,
    lon: input.alert.lon,
    emergencyType: input.alert.emergencyType,
    createdAt,
    expiresAt: new Date(createdAt.getTime() + ALERT_TTL_MS),
    hopLimit: input.alert.hopLimit,
  };
}

export class SimulatedPhone {
  readonly alertLog: AlertLogEntry[] = [];
  private readonly neighbors = new Set<SimulatedPhone>();
  private readonly seenMessages = new Map<string, number>();
  private readonly clearedAlerts = new Map<MessageId, number>();

  constructor(readonly id: string) {}

  connect(other: SimulatedPhone): void {
    this.neighbors.add(other);
    other.neighbors.add(this);
  }

  broadcast(message: ProtocolMessage): void {
    if (message.senderId !== this.id) {
      throw new Error("A phone can only originate messages from its own senderId");
    }

    const now = new Date();
    this.purgeExpired(now);
    if (!this.rememberMessage(message, now)) {
      return;
    }

    this.transmit(message);
  }

  receive(message: ProtocolMessage): void {
    const now = new Date();
    this.purgeExpired(now);
    if (message.hopLimit <= 0 || !this.rememberMessage(message, now)) {
      return;
    }

    if (message.hopLimit <= 1) {
      return;
    }

    this.transmit({ ...message, hopLimit: message.hopLimit - 1 });
  }

  purgeExpired(now: Date = new Date()): void {
    const nowMs = now.getTime();
    for (const [key, expiresAt] of this.seenMessages) {
      if (expiresAt <= nowMs) {
        this.seenMessages.delete(key);
      }
    }
    for (const [id, expiresAt] of this.clearedAlerts) {
      if (expiresAt <= nowMs) {
        this.clearedAlerts.delete(id);
      }
    }
  }

  private rememberMessage(message: ProtocolMessage, now: Date): boolean {
    if (message.expiresAt.getTime() <= now.getTime()) {
      return false;
    }
    if (message.type === "alert" && this.clearedAlerts.has(message.id)) {
      return false;
    }

    const seenKey = `${message.id}:${message.type}`;
    if (this.seenMessages.has(seenKey)) {
      return false;
    }
    this.seenMessages.set(seenKey, message.expiresAt.getTime());

    if (message.type === "alert") {
      this.alertLog.push({
        id: message.id,
        lat: message.lat,
        lon: message.lon,
        createdAt: message.createdAt,
        emergencyType: message.emergencyType,
        cancelledAt: null,
      });
    } else {
      this.clearedAlerts.set(message.id, now.getTime() + ALERT_TTL_MS);
      const logEntry = this.alertLog.find((entry) => entry.id === message.id);
      if (logEntry) {
        logEntry.cancelledAt = message.createdAt;
      }
    }

    return true;
  }

  private transmit(message: ProtocolMessage): void {
    for (const neighbor of this.neighbors) {
      neighbor.receive(message);
    }
  }
}
