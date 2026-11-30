import { z } from 'zod';
import { memoryCategories, memorySections } from '../shared/memory';
const text = (max:number) => z.string().trim().min(1).max(max).refine(value=>!value.includes('<!-- memory-'),'内容不能包含记忆文件控制标记');
export const memorySourceSchema = z.object({messageId:z.string().uuid().optional(),nodeId:z.string().uuid().optional(),url:z.string().url().refine(value=>/^https?:\/\//.test(value)).optional(),excerpt:text(1200),label:text(160).optional()});
export const memoryEntrySchema = z.object({id:z.string().uuid().optional(),section:z.enum(memorySections),kind:z.enum(['user','observation','inference','reference']),text:text(6000),evidence:text(1800),sources:z.array(memorySourceSchema).max(12).default([])});
export const memoryUpdateSchema = z.object({topicId:z.string().uuid().optional(),expectedRevision:z.string().uuid().optional(),title:text(120).optional(),category:z.enum(memoryCategories).optional(),keywords:z.array(text(60)).max(20).optional(),summary:text(400).optional(),entries:z.array(memoryEntrySchema).default([]),removeEntryIds:z.array(z.string().uuid()).default([])});
