import { param } from './params';

/** URL flags for isolating subsystems while debugging, e.g. `?no=post,mesh`. */
export const enabled = (feature: 'post' | 'mesh' | 'fluid' | 'particles' | 'entities' | 'sim' | 'readback' | 'meshfx' | 'lamps' | 'laser') =>
  !(param('no') ?? '').split(',').includes(feature);
