import React,{useContext} from 'react';
export type Section='settings'|'mode'|'governance'|'display'|'language'|'network'|'system'|'history'|'about'|'feedback'|'restore'|'tour'|'chat';
const context=React.createContext<{open:(section:Section)=>void;home:()=>void}|null>(null);
export const PackSharedProvider=context.Provider;
export function usePackShared(){return useContext(context);}
