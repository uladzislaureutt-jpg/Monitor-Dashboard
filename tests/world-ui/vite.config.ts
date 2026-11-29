import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react(),{name:'world-trends-fixtures',enforce:'pre',resolveId(source,importer){
 if(source==='../api'&&(importer?.endsWith('/src/views/WorldTrendsView.tsx')||importer?.endsWith('/src/components/VisualStories.tsx')||importer?.endsWith('/src/components/WorldSourceCatalog.tsx')))return '\0world-api';
 if(source==='../components/PublicationCard'&&importer?.endsWith('/src/views/WorldTrendsView.tsx'))return '\0world-card';
},load(id){
 if(id==='\0world-api')return `import {overview,publication} from '/tests/world-ui/fixtures.ts';export const desktopApi={worldTrends:async days=>{window.__periods=(window.__periods||[]).concat(days);return overview(days,new URLSearchParams(location.search).has('expanded')?15:11)},archive:async options=>{window.__archives=(window.__archives||[]).concat(options);return {total:55,items:Array.from({length:Math.min(50,55-options.offset)},(_,i)=>publication(options.offset+i+1,options.source))}},openUrl:async()=>{}};`;
 if(id==='\0world-card')return `import React from "react";export const PublicationCard=({item})=>React.createElement("article",{className:"publication-card"},React.createElement("b",null,item.source),React.createElement("h3",null,item.title),React.createElement("p",null,item.excerpt));`;
}}],server:{port:1422,strictPort:true}});
