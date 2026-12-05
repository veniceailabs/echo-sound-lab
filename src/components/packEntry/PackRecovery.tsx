import React from 'react';
import {PackHeading} from './PackEntry';
import {PackNotice} from './PackAudio';

type Props=React.PropsWithChildren<{workspace:'AI Voice'|'Make a Video'|'Make a Song'}>;
type State={error?:Error;id?:string};
export class PackRecovery extends React.Component<Props,State>{
  declare props:Readonly<Props>;
  declare setState:React.Component<Props,State>['setState'];
  state:State={};
  static getDerivedStateFromError(error:Error):State{return {error,id:'ESL-'+Date.now().toString(36).toUpperCase()};}
  render(){
    const {workspace,children}=this.props;
    const {error,id}=this.state;
    if(!error)return children;
    return <div data-testid={workspace==='Make a Song'?'pack-make-recovery':'pack-media-recovery'}>
      <PackHeading eyebrow="RECOVERY MODE" title={workspace==='AI Voice'?'AI Voice hit an error.':workspace==='Make a Song'?'Let’s get the studio back.':'Making the video hit a problem.'} subtitle="Choose how you want to recover."/>
      <div className="esl-pack-narrow esl-pack-vactions">
        <PackNotice title="Unsaved work may be affected">{workspace==='AI Voice'?'Saved browser recordings may still be available. An unsaved recording or console setup may be lost.':workspace==='Make a Song'?'Keep your original beat and any file you already downloaded. Unsaved takes from this tab may not be recoverable.':'Keep the original song file. Your setup or unfinished video may be lost.'}</PackNotice>
        <section className="esl-pack-mix-panel esl-pack-voice-panel"><h2>Recovery details</h2><p>Error ID: {id}</p><details><summary>Technical details</summary><p>{error.message}</p></details></section>
        <div className="esl-pack-voice-actions"><button type="button" className="esl-pack-primary" onClick={()=>this.setState({error:undefined,id:undefined})}>Reset Workspace</button><button type="button" className="esl-pack-secondary" onClick={()=>window.location.reload()}>Reload App</button></div>
      </div></div>;
  }
}
