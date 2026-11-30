export type MemorySource = {messageId?:string;nodeId?:string;url?:string;excerpt:string;label?:string;available?:boolean};
export type MemoryEntry = {id:string;section:string;kind:'user'|'observation'|'inference'|'reference';text:string;evidence:string;sources:MemorySource[];updatedAt:string};
export type MemoryUpdate = {topicId?:string;content?:string;sources?:MemorySource[];expectedRevision?:string;title?:string;category?:string;keywords?:string[];summary?:string;entries:(Omit<MemoryEntry,'id'|'updatedAt'>&{id?:string})[];removeEntryIds:string[]};
export type MemoryTopic = {id:string;revision:string;title:string;category:string;keywords:string[];summary:string;updatedAt:string;entries:MemoryEntry[]};
export type MemorySummary = Omit<MemoryTopic,'entries'> & {entryCount:number};
export type MemoryProgress = {action:'read'|'updated'|'deleted';title:string};

export type MemoryMain = {id:'main';revision:string;content:string;updatedAt:string;sources:MemorySource[]};
