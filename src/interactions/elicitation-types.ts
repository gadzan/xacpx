import type { ConversationTurnCorrelation } from "../control/conversation-control-dtos";
export type ChannelElicitationValue = string | number | boolean | string[];
export interface ChannelElicitationOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}
export type ChannelElicitationField =
  | {
      readonly kind: "text";
      readonly key: string;
      readonly title: string;
      readonly description?: string;
      readonly required: boolean;
      readonly defaultValue?: string;
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly pattern?: string;
      readonly format?: string;
    }
  | {
      readonly kind: "single-select";
      readonly key: string;
      readonly title: string;
      readonly description?: string;
      readonly required: boolean;
      readonly options: readonly ChannelElicitationOption[];
      readonly defaultValue?: string;
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly format?: string;
      readonly pattern?: string;
    }
  | {
      readonly kind: "number";
      readonly key: string;
      readonly title: string;
      readonly description?: string;
      readonly required: boolean;
      readonly integer: boolean;
      readonly minimum?: number;
      readonly maximum?: number;
      readonly defaultValue?: number;
    }
  | {
      readonly kind: "boolean";
      readonly key: string;
      readonly title: string;
      readonly description?: string;
      readonly required: boolean;
      readonly defaultValue?: boolean;
    }
  | {
      readonly kind: "multi-select";
      readonly key: string;
      readonly title: string;
      readonly description?: string;
      readonly required: boolean;
      readonly options: readonly ChannelElicitationOption[];
      readonly minItems?: number;
      readonly maxItems?: number;
      readonly defaultValue?: readonly string[];
    };
export interface ChannelElicitationRequest {
  readonly requestId: string;
  readonly chatKey: string;
  readonly accountId?: string;
  readonly replyContextToken?: string;
  readonly conversation?: Readonly<ConversationTurnCorrelation>;
  readonly chatType?: "direct" | "group";
  readonly requester: {
    readonly senderId: string;
    readonly senderName?: string;
    readonly isOwner?: boolean;
  };
  readonly agent: {
    readonly name: string;
    readonly sessionAlias?: string;
  };
  readonly message: string;
  readonly mode: "form";
  readonly fields: readonly ChannelElicitationField[];
  readonly schemaTitle?: string;
  readonly schemaDescription?: string;
  readonly expiresAt: number;
  readonly signal: AbortSignal;
}
export type ChannelElicitationDecision =
  | {
      action: "accept";
      responderId: string;
      content?: Record<string, ChannelElicitationValue> | null;
    }
  | {
      action: "decline" | "cancel";
      responderId: string;
    };
export type ChannelElicitationMode = "form";
export interface MessageChannelElicitationRuntime {
  readonly elicitationModes?: readonly ChannelElicitationMode[];
  requestElicitation?(request: ChannelElicitationRequest): Promise<ChannelElicitationDecision>;
}
