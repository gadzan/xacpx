export interface ThreadMentionDraft {
  range: [number, number];
  handle: string;
}

export interface ThreadComposerPayload {
  text: string;
  mentions?: ThreadMentionDraft[];
}
