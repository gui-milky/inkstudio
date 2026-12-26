import { describe, expect, it } from 'vitest';
import type { LayerItem } from '../../types/editor';
import {
  computeBatchReorderLayers,
  computeMergeFolderLayers,
  isLayerEffectivelyLocked,
  resolveLiquifyTargetLayers,
  resolveUnlockedAncestorEscape,
  resolveUnlockedInsertionTarget,
} from '../../hooks/layerManager/layerTreeOps';
import { filterLayerTree } from '../layerOrganization';
import { getCursorStyle } from '../../components/canvasArea/types';

function makeLayer(
  id: string,
  name: string,
  type: LayerItem['type'] = 'raster',
  parentId: string | null = null,
  locked = false
): LayerItem {
  return {
    id,
    name,
    type,
    visible: true,
    opacity: 1,
    blendMode: type === 'folder' || type === 'frame-folder' ? 'pass-through' : 'normal',
    locked,
    parentId,
    thumbnailUrl: '',
  };
}

describe('Layer lock inheritance, reordering, placement, and CSP conventions', () => {
  const tree: LayerItem[] = [
    makeLayer('unlocked-root', 'Unlocked Root', 'raster', null, false),
    makeLayer('locked-folder', 'Locked Folder', 'folder', null, true),
    makeLayer('child-in-locked', 'Child In Locked', 'raster', 'locked-folder', false),
    makeLayer('locked-child-in-locked', 'Locked Child In Locked', 'raster', 'locked-folder', true),
    makeLayer('nested-in-locked', 'Nested Folder', 'folder', 'locked-folder', false),
    makeLayer('grandchild-in-locked', 'Grandchild', 'raster', 'nested-in-locked', false),
    makeLayer('unlocked-folder', 'Unlocked Folder', 'folder', null, false),
    makeLayer('unlocked-sibling', 'Unlocked Sibling', 'raster', 'unlocked-folder', false),
    makeLayer('locked-sibling', 'Locked Sibling', 'raster', 'unlocked-folder', true),
    makeLayer('bg', 'Background', 'raster', null, true),
  ];

  it('dragging unlocked layers out of / into locked groups dynamically updates effective lock without mutating locked flag', () => {
    expect(isLayerEffectivelyLocked(tree, 'child-in-locked')).toBe(true);
    expect(tree.find((l) => l.id === 'child-in-locked')?.locked).toBe(false);

    // Drag unlocked child OUT of locked folder (above unlocked-root) -> becomes unlocked
    const movedOut = computeBatchReorderLayers(
      tree,
      ['child-in-locked'],
      'child-in-locked',
      'unlocked-root',
      'above'
    );
    expect(movedOut.find((l) => l.id === 'child-in-locked')?.parentId).toBeNull();
    expect(movedOut.find((l) => l.id === 'child-in-locked')?.locked).toBe(false);
    expect(isLayerEffectivelyLocked(movedOut, 'child-in-locked')).toBe(false);

    // Drag unlocked layer INTO locked folder -> becomes effectively locked, own locked stays false
    const movedIn = computeBatchReorderLayers(
      movedOut,
      ['child-in-locked'],
      'child-in-locked',
      'locked-folder',
      'inside'
    );
    expect(movedIn.find((l) => l.id === 'child-in-locked')?.parentId).toBe('locked-folder');
    expect(movedIn.find((l) => l.id === 'child-in-locked')?.locked).toBe(false);
    expect(isLayerEffectivelyLocked(movedIn, 'child-in-locked')).toBe(true);

    // Drag individually locked child OUT of locked folder -> stays locked
    const lockedMovedOut = computeBatchReorderLayers(
      tree,
      ['locked-child-in-locked'],
      'locked-child-in-locked',
      'unlocked-root',
      'above'
    );
    expect(lockedMovedOut.find((l) => l.id === 'locked-child-in-locked')?.parentId).toBeNull();
    expect(lockedMovedOut.find((l) => l.id === 'locked-child-in-locked')?.locked).toBe(true);
    expect(isLayerEffectivelyLocked(lockedMovedOut, 'locked-child-in-locked')).toBe(true);

    // Reorder locked folder itself above unlocked-root -> allowed and preserves children
    const folderReordered = computeBatchReorderLayers(
      tree,
      ['locked-folder'],
      'locked-folder',
      'unlocked-root',
      'above'
    );
    expect(folderReordered[0].id).toBe('locked-folder');
    expect(isLayerEffectivelyLocked(folderReordered, 'child-in-locked')).toBe(true);
  });

  it('resolves unlocked insertion target above the topmost locked ancestor folder', () => {
    // Anchor inside locked folder -> escapes above locked-folder (index 1, parentId null)
    expect(resolveUnlockedInsertionTarget(tree, 'child-in-locked')).toEqual({
      parentId: null,
      insertIndex: 1,
    });
    expect(resolveUnlockedInsertionTarget(tree, 'grandchild-in-locked')).toEqual({
      parentId: null,
      insertIndex: 1,
    });
    // Anchor IS the locked folder itself -> escapes above locked-folder
    expect(resolveUnlockedInsertionTarget(tree, 'locked-folder')).toEqual({
      parentId: null,
      insertIndex: 1,
    });
    // Standalone locked layer inside unlocked folder -> stays in unlocked folder
    expect(resolveUnlockedInsertionTarget(tree, 'locked-sibling')).toEqual({
      parentId: 'unlocked-folder',
      insertIndex: 8,
    });
    // Ancestor escape for duplicate: only triggers when a strict ancestor is locked
    expect(resolveUnlockedAncestorEscape(tree, 'child-in-locked')).toEqual({
      parentId: null,
      insertIndex: 1,
    });
    expect(resolveUnlockedAncestorEscape(tree, 'locked-folder')).toBeNull();
    expect(resolveUnlockedAncestorEscape(tree, 'locked-sibling')).toBeNull();
  });

  it('blocks merge folder when folder is locked, inside locked ancestor, or has locked descendants', () => {
    expect(computeMergeFolderLayers(tree, 'locked-folder')).toBeNull();
    expect(computeMergeFolderLayers(tree, 'nested-in-locked')).toBeNull();
    expect(computeMergeFolderLayers(tree, 'unlocked-folder')).toBeNull();
  });

  it('excludes effectively locked layers in Liquify while keeping unlocked siblings editable', () => {
    const res = resolveLiquifyTargetLayers(
      'selected',
      tree,
      'unlocked-folder',
      ['unlocked-folder'],
      () => true
    );
    expect(res).toEqual({
      ok: true,
      multiLayer: false,
      layerIds: ['unlocked-sibling'],
    });

    const lockedRes = resolveLiquifyTargetLayers(
      'selected',
      tree,
      'locked-folder',
      ['locked-folder'],
      () => true
    );
    expect(lockedRes.ok).toBe(false);
  });

  it('matches effectively locked children when filtering by Locked', () => {
    const filtered = filterLayerTree(tree, {
      query: '',
      kind: 'locked',
      colorLabel: 'all',
    });
    expect(filtered.directMatchIds.has('locked-folder')).toBe(true);
    expect(filtered.directMatchIds.has('child-in-locked')).toBe(true);
    expect(filtered.directMatchIds.has('grandchild-in-locked')).toBe(true);
    expect(filtered.directMatchIds.has('unlocked-root')).toBe(false);
  });

  it('shows not-allowed cursor for editing tools on locked layers while preserving navigation/pipette/selection', () => {
    const base = {
      isOverCanvas: true,
      isResizingBrush: false,
      heldModifierAction: 'none' as const,
      isZoomDragging: false,
      isRotating: false,
      isRotateModifier: false,
      isPanning: false,
      isSpaceDown: false,
      activeLayerLocked: true,
    };
    expect(getCursorStyle({ ...base, tool: 'brush' })).toEqual({ cursor: 'not-allowed' });
    expect(getCursorStyle({ ...base, tool: 'eraser' })).toEqual({ cursor: 'not-allowed' });
    expect(getCursorStyle({ ...base, tool: 'fill' })).toEqual({ cursor: 'not-allowed' });
    expect(getCursorStyle({ ...base, tool: 'liquify', liquifyTarget: 'current' })).toEqual({
      cursor: 'not-allowed',
    });
    expect(getCursorStyle({ ...base, tool: 'liquify', liquifyTarget: 'visible' })).toEqual({
      cursor: 'none',
    });
    expect(getCursorStyle({ ...base, tool: 'brush', isSpaceDown: true })).toEqual({
      cursor: 'grab',
    });
    expect(getCursorStyle({ ...base, tool: 'select-rect' }).cursor).not.toBe('not-allowed');
  });
});
