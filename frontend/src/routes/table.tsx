import { useSearchParams } from 'react-router-dom';
import ScenePlayer, { type Scene } from '@/components/scene-player';
import scenes from '@/fixtures/scenes.json';

/** One scene, full screen: `/gallery/table?scene=bust&step=2`. */
export default function TableRoute() {
  const [params] = useSearchParams();
  const all = scenes as unknown as Scene[];
  const scene = all.find((s) => s.id === params.get('scene')) ?? all.at(-1)!;
  const step = Math.min(Number(params.get('step') ?? 0), scene.steps.length);
  return (
    <main className="mx-auto h-full max-w-[1400px] px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:px-5">
      <h1 className="sr-only">{scene.title}</h1>
      <ScenePlayer key={`${scene.id}-${step}`} scene={scene} start={step} />
    </main>
  );
}
