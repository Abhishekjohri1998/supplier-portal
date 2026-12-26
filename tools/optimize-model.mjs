/**
 * Turns the original sample model into the one the portal serves, and prints both sizes.
 * Usage: npm install && npm run optimize
 */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, getSceneVertexCount, meshopt, prune, simplify, textureCompress, VertexCountMethod, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const SOURCE = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/CarConcept/glTF-Binary/CarConcept.glb';
const models = new URL('../assets/models/', import.meta.url);
const input = fileURLToPath(new URL('car-concept.original.glb', models));
const output = fileURLToPath(new URL('car-concept.glb', models));

if (!existsSync(input)) writeFileSync(input, Buffer.from(await (await fetch(SOURCE)).arrayBuffer()));
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const doc = await io.read(input);
doc.setLogger(new Logger(Logger.Verbosity.ERROR));
const triangles = () => getSceneVertexCount(doc.getRoot().listScenes()[0], VertexCountMethod.RENDER) / 3;
const count = () => ({ triangles: Math.round(triangles()), materials: doc.getRoot().listMaterials().length, textures: doc.getRoot().listTextures().length });
const before = { bytes: statSync(input).size, ...count() };

/**
 * Real glass (transmission) makes three.js draw the whole scene twice, which integrated graphics cannot afford.
 * Plain see-through material looks close enough for reviewing a part. Colour variants are not needed here.
 */
for (const material of doc.getRoot().listMaterials()) {
  if (material.getExtension('KHR_materials_transmission')) {
    const [r, g, b] = material.getBaseColorFactor();
    material.setAlphaMode('BLEND').setBaseColorFactor([r, g, b, 0.35]);
  }
}
for (const extension of doc.getRoot().listExtensionsUsed()) {
  if (['KHR_materials_transmission', 'KHR_materials_volume', 'KHR_materials_iridescence', 'KHR_materials_variants'].includes(extension.extensionName)) extension.dispose();
}

await doc.transform(
  dedup(),
  prune(),
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0.45, error: 0.0008, lockBorder: true }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024] }),
  // Nodes are not joined or flattened: comments are pinned to named parts, so the part tree has to survive.
  meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
);
const file = await io.writeBinary(doc);
writeFileSync(output, file);
console.table({ before, after: { bytes: file.byteLength, ...count() } });
