import { createHash } from 'node:crypto';
import { isMapPair, type ConversationMapData, type MapDiscussion } from '../shared/conversation-map';
import type { Store } from './store';

export const mapKey = (sessionId: string) => 'map-annotations:' + sessionId;
type SavedGroup = MapDiscussion & { fingerprint: string };

function fingerprint(ids: string[], versions: Map<string, string>) {
  return createHash('sha256').update(JSON.stringify(ids.map(id => versions.get(id)))).digest('hex');
}

export function saveMapGroups(store: Store, sessionId: string, groups: MapDiscussion[], versions: Map<string, string>) {
  const saved = groups.map(group => ({ ...group, fingerprint: fingerprint(group.messageIds, versions) }));
  store.run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',
    mapKey(sessionId), JSON.stringify(saved));
}

export function mapSnapshot(store: Store, sessionId: string, includeEnd = false) {
  const versions = new Map<string, string>();
  const data = store.conversationMap(sessionId, includeEnd, versions);
  const row = store.one('SELECT value_json FROM settings WHERE key=?', mapKey(sessionId));
  const saved: SavedGroup[] = row ? JSON.parse(row.value_json) : [];
  const positions = new Map(data.messages.map((m, i) => [m.id, i]));
  const existing = new Set<string>();
  const byMessage = new Map<string, MapDiscussion>();
  const groups: MapDiscussion[] = [];
  for (const { fingerprint: prior, ...group } of saved) {
    const ids = group.messageIds;
    for (const id of ids) existing.add(id);
    const start = positions.get(ids[0]);
    if (start === undefined || ids.some((id, i) => positions.get(id) !== start + i) ||
        prior !== fingerprint(ids, versions)) continue;
    groups.push(group);
    for (const id of ids) byMessage.set(id, group);
  }

  // Invalidate one hop from new messages only. Do not flood through the
  // neighbours of a group just because one of its members touched an addition.
  const adjacent = new Set<MapDiscussion>();
  for (const { id, parentId } of data.messages) {
    if (!parentId) continue;
    const neighbour = !existing.has(id) ? byMessage.get(parentId) : !existing.has(parentId) ? byMessage.get(id) : undefined;
    if (neighbour) adjacent.add(neighbour);
  }
  // After deletions two previously independent messages may now form a pair.
  for (const [i, message] of data.messages.entries()) {
    const previous = data.messages[i - 1];
    if (!isMapPair(previous, message)) continue;
    const a = byMessage.get(previous.id), b = byMessage.get(message.id);
    if (a !== b) {
      if (a) adjacent.add(a);
      if (b) adjacent.add(b);
    }
  }
  const pendingIds = data.messages.filter(m => {
    const group = byMessage.get(m.id);
    return !group || adjacent.has(group);
  }).map(m => m.id);
  if (groups.length) data.annotations = { groups, pendingIds };
  return { data, versions, pendingIds, kept: groups.filter(group => !adjacent.has(group)), positions };
}

// Called inside the deletion transaction. A deleted message or branch must
// not leave its extracted summary in the session cache.
export function pruneMapGroups(store: Store, streamId: string, deletedMessageId?: string) {
  const key = mapKey(store.need('streams', streamId).session_id);
  const row = store.one('SELECT value_json FROM settings WHERE key=?', key);
  if (!row) return;
  const saved: SavedGroup[] = JSON.parse(row.value_json);
  const remaining = new Set(store.all(`SELECT id FROM messages WHERE status!='deleted'
    AND stream_id IN (SELECT id FROM streams WHERE session_id=(SELECT session_id FROM streams WHERE id=?))`, streamId).map(m => m.id));
  const valid = saved.filter(g => g.messageIds.every(id => id !== deletedMessageId && remaining.has(id)));
  if (!valid.length) store.run('DELETE FROM settings WHERE key=?', key);
  else if (valid.length !== saved.length) store.run('UPDATE settings SET value_json=? WHERE key=?', JSON.stringify(valid), key);
}
