import { useState } from "react";
import { Image } from "antd";

// Keep only the clicked group open. The original image is fetched on demand.
export function useImageGallery(){
    const [group,setGroup]=useState<{urls:string[];current:number}>();
    return {
        show:(urls:string[],current:number)=>setGroup({urls,current}),
        preview:group && <Image.PreviewGroup items={group.urls} preview={{
            open:true,current:group.current,zIndex:2200,
            onChange:current=>setGroup({...group,current}),
            onOpenChange:open=>{if(!open)setGroup(undefined);},
        }}/>,
    };
}
