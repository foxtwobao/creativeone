import { useImageGallery } from "@/hooks/use-image-gallery";
import { useState } from "react";
import { App, Button, Input, InputNumber } from "antd";
import { ChevronDown, ImagePlus, SlidersHorizontal, X } from "lucide-react";
import { CreationPrice } from "@/components/creation-price";
import { ModelPicker } from "@/components/model-picker";
import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { VideoSettingsPanel } from "@/components/video-settings-panel";
import { AudioSettingsPanel } from "@/components/audio-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { archiveMedia } from "@/stores/use-asset-store";
import { imagePreviewUrl } from "@/services/image-storage";
import { imageModelSelectionPatch, modelAudioTypeOf, modelImageProfileOf, modelOptionName, modelVideoProfileOf,
    selectableModelsByCapability, useEffectiveConfig, videoModelSelectionPatch, type AiConfig } from "@/stores/use-config-store";
import { audioInputError, defaultAudioInput, type AudioInput } from "../../../../shared/audio";
import type { ModelPricing } from "../../../../shared/account-pricing";
import type { GenerationRevision } from "@/services/api/server-agent";

type Media = {url:string; mimeType:string; durationMs?:number};
type Job = { id?:string; kind:"image"|"video"|"audio"; prompt:string; count?:number; references:string[];
    referenceMedia?:Media[]; parameters:Partial<Record<"size"|"quality"|"background"|"videoSize"|"vquality"|"seconds"|"videoMode"|"generateAudio"|"watermark"|"fastMode",string>> & {model:string;audioInput?:AudioInput} };

export function audioSummary(value:unknown){
    const audio=value as AudioInput;
    if(audio.mode==="single")return "单人配音 · "+audio.voice;
    if(audio.mode==="duo")return audio.speakers.map(s=>s.name+" · "+s.voice).join(" / ");
    return audio.mode==="instrumental"?"纯音乐 · 无人声":"歌曲 · 含人声";
}

function initialConfig(base:AiConfig,job:Job,model:string):AiConfig {
    const p=job.parameters;
    const image=job.kind==="image" ? modelImageProfileOf(base,model)?.defaults : undefined;
    const video=job.kind==="video" ? modelVideoProfileOf(base,model).defaults : undefined;
    return {...base,model,count:String(job.count??1),quality:p.quality??image?.quality??"",size:p.size??image?.size??"",
        background:p.background??image?.background??"",videoSize:p.videoSize??video?.ratio??"",vquality:p.vquality??video?.resolution??"",
        videoSeconds:p.seconds??video?.seconds??"",videoMode:p.videoMode??video?.mode??"",
        videoGenerateAudio:p.generateAudio??String(video?.generateAudio??false),videoWatermark:p.watermark??String(video?.watermark??false),
        videoFastMode:p.fastMode??video?.fastMode??""};
}

export function GenerationEditor({job,pricing,busy,save,cancel,allowed,maxCount,editing,start}:{
    editing:boolean;start:()=>void;
    job:Job;pricing?:ModelPricing;busy:boolean;save:(edit:GenerationRevision)=>Promise<void>;cancel:()=>void;allowed:string[];maxCount?:number;
}){
    const base=useEffectiveConfig(),theme=canvasThemes[useThemeStore(s=>s.theme)];
    const {message}=App.useApp();
    const {kind}=job;
    const gallery=useImageGallery();
    const choices=selectableModelsByCapability(base,kind).filter(value=>allowed.includes(modelOptionName(value)));
    const [draft,setDraft]=useState(()=>initialConfig(base,job,choices.find(value=>modelOptionName(value)===job.parameters.model)??""));
    const [prompt,setPrompt]=useState(job.prompt);
    const [sound,setSound]=useState<AudioInput|undefined>(()=>job.parameters.audioInput);
    const [refs,setRefs]=useState<Media[]>(()=>job.referenceMedia??job.references.map(url=>({url,mimeType:"image/"})));
    const [uploading,setUploading]=useState(false);
    const model=draft.model;
    const config={...draft,channels:base.channels.map(c=>({...c,models:c.models.filter(m=>allowed.includes(m.name))}))};
    const audioType=kind==="audio"?modelAudioTypeOf(config,model):undefined;
    const audio=sound && ("text" in sound ? {...sound,text:prompt} : {...sound,description:prompt});
    const profile=kind==="video"?modelVideoProfileOf(config,model):undefined;
    const changeModel=(next:string)=>{
        if(next===model || busy)return;
        start();
        if(kind==="audio" && modelAudioTypeOf(config,next)!==audioType)setSound(defaultAudioInput(modelAudioTypeOf(config,next)));
        const patch=kind==="video"?videoModelSelectionPatch(config,next):kind==="image"?imageModelSelectionPatch(config,next):{};
        setDraft({...config,...patch,model:next});
    };
    const change=(key:keyof AiConfig,value:string)=>{if(!busy && config[key]!==value){start();setDraft(prev=>({...prev,[key]:value}));}};
    const upload=async(file?:File)=>{
        if(!file)return;
        start();setUploading(true);
        try{const image=await archiveMedia(file);setRefs(prev=>[...prev,{url:image.url,mimeType:image.mimeType}]);}
        catch(error){message.error(error instanceof Error?error.message:"上传失败");}
        finally{setUploading(false);}
    };
    const count=job.count===undefined ? undefined : Number(config.count);
    const imageCount=refs.filter(ref=>ref.mimeType.startsWith("image/")).length;
    const panel={config,theme,showTitle:false,className:"min-w-0 space-y-4",onConfigChange:change,referenceImageCount:imageCount};
    const error=!choices.includes(model)?"请选择可用的模型":audioType&&audio?audioInputError(audioType,audio):undefined;
    const submit=()=>{
        const parameters=profile?{
            videoSize:config.videoSize,vquality:config.vquality,videoMode:config.videoMode,
            ...profile.durationConfigurable?{seconds:config.videoSeconds}:{},
            ...profile.audioOptions?{generateAudio:config.videoGenerateAudio,watermark:config.videoWatermark}:{},
            ...profile.fastModeOptions?{fastMode:config.videoFastMode}:{},
        }:kind==="audio"?{audioInput:audio}:{size:config.size,quality:config.quality,background:config.background};
        return save({nodeId:job.id,model:modelOptionName(model),prompt,parameters,references:refs.map(ref=>ref.url),count});
    };
    const summary=kind==="audio" && audio ? audioSummary(audio) : kind==="video" ?
        [config.videoSize,config.vquality,profile?.durationConfigurable && config.videoSeconds+" 秒",count && count+" 项"].filter(Boolean).join(" · ") :
        [config.size,config.quality,(count??1)+" 张"].filter(Boolean).join(" · ");
    return <fieldset aria-label="修改生成草稿" className="min-w-0 space-y-3" disabled={busy||uploading}>
        <Input.TextArea variant="filled" aria-label={kind==="audio"?"音频文案":"生成提示词"} autoSize={{minRows:2,maxRows:8}} value={prompt} onChange={e=>{start();setPrompt(e.target.value);}}/>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
            <ModelPicker config={config} value={model} capability={kind} onChange={changeModel} className="!max-w-full"/>
            <span className="min-w-0 break-words text-xs text-muted-foreground">{summary}</span>
        </div>
        {gallery.preview}
        {kind!=="audio" && <div className="flex flex-wrap items-center gap-2">
            {refs.map((ref,i)=><div key={i} className="relative">
                {ref.mimeType.startsWith("image/")?<button type="button" className="block cursor-zoom-in" aria-label={"预览素材 "+(i+1)} onClick={()=>{
                    const images=refs.filter(r=>r.mimeType.startsWith("image/"));
                    gallery.show(images.map(r=>r.url),images.indexOf(ref));
                }}><img src={imagePreviewUrl(ref.url)} alt={"素材 "+(i+1)} className="size-14 rounded-lg object-cover"/></button> :
                    <a className="grid size-14 place-items-center rounded-lg bg-muted text-xs" href={ref.url} target="_blank" rel="noreferrer">{ref.mimeType.startsWith("audio/")?"音频":"视频"} {i+1}</a>}
                <button type="button" aria-label={"移除素材 "+(i+1)} className="absolute -right-1 -top-1 rounded-full border border-border bg-card p-1" onClick={()=>{start();setRefs(refs.filter((_,j)=>i!==j));}}><X size={12}/></button>
            </div>)}
            <label className="flex cursor-pointer items-center gap-1 rounded-lg border border-dashed border-current/30 px-3 py-2 text-xs hover:bg-current/5">
                <ImagePlus size={14}/>{uploading?"上传中…":"参考图"}<input hidden type="file" accept="image/*" onChange={e=>{void upload(e.target.files?.[0]);e.target.value="";}}/></label>
        </div>}
        <details className="group/params min-w-0 rounded-xl border border-border">
            <summary role="button" aria-label="修改参数和素材" className="!flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium hover:bg-muted/60 [&::-webkit-details-marker]:hidden">
                <SlidersHorizontal size={14}/>调整生成参数<ChevronDown className="ml-auto size-4 transition-transform group-open/params:rotate-180"/>
            </summary>
            <div className="space-y-3 p-3 pt-1">
        {kind==="image" && <ImageSettingsPanel {...panel} maxCount={job.id?1:maxCount}/>}
        {kind==="video" && <>
            <VideoSettingsPanel {...panel} referenceMedia={{videos:refs.filter(r=>r.mimeType.startsWith("video/")),audios:refs.filter(r=>r.mimeType.startsWith("audio/"))}}/>
            {count!==undefined && <label className="flex items-center justify-between text-sm">生成数量<InputNumber min={1} max={maxCount} precision={0} value={count} onChange={value=>change("count",String(value??1))}/></label>}
        </>}
        {audioType && audio && <AudioSettingsPanel compact input={audio} type={audioType} showBody={false} onChange={value=>{start();setSound(value);}}/>}
            </div>
        </details>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <CreationPrice pricing={pricing} kind={kind} model={modelOptionName(model)} count={count??1}/>
        {editing && <div className="flex flex-wrap justify-end gap-2">
            <Button disabled={busy||uploading} onClick={cancel}>取消修改</Button>
            <Button type="primary" disabled={busy||uploading||!prompt.trim()||!!error} onClick={submit}>保存并重新核对</Button>
        </div>}
    </fieldset>;
}
