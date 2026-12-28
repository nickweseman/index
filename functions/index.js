import { BUILD } from '../src/build.generated.js';
import { handle } from '../src/handle.js';

export const onRequestGet = ({ env }) => handle(env, fetch, BUILD);
