import type { Anchor, Role, Status } from './types';

export type MapDiscussion = { messageIds: string[]; question: string; answer: string };
export type MapMessage = { length?: number; id: string; streamId: string; parentId: string | null; role: Role; kind: 'user' | 'assistant' | 'note' | 'document'; status: Status; preview: string };
export type MapBranch = { anchor: Anchor; parentMessageId: string; parentStreamId: string };
export type MapAnnotations = { groups: MapDiscussion[]; pendingIds: string[] };
export type MapProgress = { completed: number; total: number; activeIds: string[] };
export type ConversationMapData = { annotations?: MapAnnotations; revision?: string; rootStreamId: string; messages: MapMessage[]; branches: MapBranch[] };
export type MapPoint = MapMessage & { x: number; y: number };
export type MapSearchHit = { messageId: string; excerpt: string; slotId?: string; nodeId?: string; quote?: boolean };

// A reply that belongs to a question can never start its own discussion.
export function isMapPair(question: MapMessage | undefined, reply: MapMessage) {
  return question?.kind === 'user' && reply.kind === 'assistant' &&
    question.streamId === reply.streamId && question.id === reply.parentId;
}

export function mapBranchPath(data: ConversationMapData, streamId: string) {
  const branches = new Map(data.branches.map(branch => [branch.anchor.stream_id, branch]));
  const path: MapBranch[] = [], visited = new Set<string>();
  while (streamId !== data.rootStreamId) {
    const branch = branches.get(streamId);
    if (!branch || visited.has(streamId)) throw new Error('该分支已发生变化，请重新打开对话地图');
    visited.add(streamId); path.unshift(branch); streamId = branch.parentStreamId;
  }
  return path;
}
