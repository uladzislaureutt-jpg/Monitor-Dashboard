import {createRoot} from 'react-dom/client';
import {WorldTrendsView} from '../../src/views/WorldTrendsView';
import {I18nProvider} from '../../src/i18n';
import {dashboard} from './fixtures';
import '../../src/styles.css';
window.localStorage.setItem('monitor-dashboard-locale','ru');
const params=new URLSearchParams(location.search);
const data=params.has('photos')?{...dashboard,visuals:dashboard.recent.map(item=>({...item,previewImageUrl:params.has('broken')?'/tests/world-ui/unavailable-photo':'/tests/world-ui/photo.svg'}))}:dashboard;
createRoot(document.getElementById('root')!).render(<I18nProvider><main style={{padding:24,maxWidth:1500,margin:'auto'}}><WorldTrendsView data={data} loading={false} onOpenArchive={()=>{document.body.dataset.archive='world_trends'}} onSync={()=>{document.body.dataset.synced='true'}} syncBusy={false}/></main></I18nProvider>);
