/** MapLibre expands its shader pragmas when the library loads, before any map
 * exists. Leave comments at the insertion points. Only the full 3D view needs
 * the lighting and material code, and only before compiling its first program. */
interface Shader {
  vertexSource: string;
  fragmentSource: string;
}
const shaders: Shader[] = [];

export function registerShader(shader: Shader) {
  shaders.push(shader);
  return shader;
}

export let shaded: boolean | undefined;

export function installShading(light?: (source: string) => string) {
  if (light) {
    for (const shader of shaders) {
      shader.vertexSource = light(shader.vertexSource);
      shader.fragmentSource = light(shader.fragmentSource);
    }
  }
  shaded = !!light;
}
