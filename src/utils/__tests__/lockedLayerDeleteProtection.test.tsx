import { describe, expect, it } from 'vitest';
import type { LayerItem } from '../../types/editor';
import {
  areDeleteTargetsBlockedByLock,
  computeBatchDeleteLayers,
  hasLockedDescendant,
  isLayerEffectivelyLocked,
  isLayerProtectedFromDelete,
} from '../../hooks/useLayerManager';
import { DEFAULT_COMMANDS, ShortcutManager } from '../shortcutManager';

function makeLayer(
  id: string,
  name: string,
  type: LayerItem['type'] = 'raster',
  parentId: string | null = null,
  locked: boolean = false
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

describe('Locked layer delete protection', () => {
  const tree: LayerItem[] = [
    makeLayer('bg', 'Background', 'raster', null, true),
    makeLayer('unlocked-root', 'Unlocked Root', 'raster', null, false),
    makeLayer('locked-root', 'Locked Root', 'raster', null, true),
    makeLayer('locked-folder', 'Locked Folder', 'folder', null, true),
    makeLayer('child-in-locked-folder', 'Child In Locked Folder', 'raster', 'locked-folder', false),
    makeLayer('nested-folder', 'Nested Folder', 'folder', 'locked-folder', false),
    makeLayer('grandchild-in-locked', 'Grandchild', 'raster', 'nested-folder', false),
    makeLayer('unlocked-folder', 'Unlocked Folder', 'folder', null, false),
    makeLayer('locked-child', 'Locked Child', 'raster', 'unlocked-folder', true),
    makeLayer('unlocked-child', 'Unlocked Child', 'raster', 'unlocked-folder', false),
    makeLayer('empty-unlocked-folder', 'Empty Folder', 'folder', null, false),
  ];

  it('detects direct locks and inherited locks from ancestor folders', () => {
    expect(isLayerEffectivelyLocked(tree, 'unlocked-root')).toBe(false);
    expect(isLayerEffectivelyLocked(tree, 'locked-root')).toBe(true);
    expect(isLayerEffectivelyLocked(tree, 'locked-folder')).toBe(true);
    expect(isLayerEffectivelyLocked(tree, 'child-in-locked-folder')).toBe(true);
    expect(isLayerEffectivelyLocked(tree, 'grandchild-in-locked')).toBe(true);
    expect(isLayerEffectivelyLocked(tree, 'unlocked-folder')).toBe(false);
    expect(isLayerEffectivelyLocked(tree, 'unlocked-child')).toBe(false);
  });

  it('detects folders containing locked descendants', () => {
    expect(hasLockedDescendant(tree, 'unlocked-folder')).toBe(true);
    expect(hasLockedDescendant(tree, 'empty-unlocked-folder')).toBe(false);
    expect(hasLockedDescendant(tree, 'unlocked-root')).toBe(false);
  });

  it('marks locked items, children of locked folders, and folders with locked descendants as protected', () => {
    expect(isLayerProtectedFromDelete(tree, 'locked-root')).toBe(true);
    expect(isLayerProtectedFromDelete(tree, 'locked-folder')).toBe(true);
    expect(isLayerProtectedFromDelete(tree, 'child-in-locked-folder')).toBe(true);
    expect(isLayerProtectedFromDelete(tree, 'grandchild-in-locked')).toBe(true);
    expect(isLayerProtectedFromDelete(tree, 'unlocked-folder')).toBe(true);
    expect(isLayerProtectedFromDelete(tree, 'unlocked-root')).toBe(false);
    expect(isLayerProtectedFromDelete(tree, 'unlocked-child')).toBe(false);
    expect(isLayerProtectedFromDelete(tree, 'empty-unlocked-folder')).toBe(false);
  });

  it('strictly blocks multi-selection when ANY selected item is lock-protected', () => {
    expect(areDeleteTargetsBlockedByLock(tree, ['unlocked-root', 'locked-root'], 'unlocked-root')).toBe(true);
    expect(areDeleteTargetsBlockedByLock(tree, ['unlocked-root', 'unlocked-folder'], 'unlocked-root')).toBe(true);
    expect(areDeleteTargetsBlockedByLock(tree, ['unlocked-root', 'child-in-locked-folder'], 'unlocked-root')).toBe(true);
    expect(areDeleteTargetsBlockedByLock(tree, ['unlocked-root', 'empty-unlocked-folder'], 'unlocked-root')).toBe(false);
  });

  it('computeBatchDeleteLayers refuses to delete locked layers, children of locked folders, folders with locked children, or mixed selections', () => {
    for (const blockedTargets of [
      ['locked-root'],
      ['locked-folder'],
      ['child-in-locked-folder'],
      ['grandchild-in-locked'],
      ['unlocked-folder'],
      ['unlocked-root', 'locked-root'],
      ['unlocked-root', 'unlocked-folder'],
    ]) {
      const res = computeBatchDeleteLayers(tree, blockedTargets, blockedTargets[0]);
      expect(res.deletedIds).toEqual([]);
      expect(res.nextLayers).toBe(tree);
    }
  });

  it('computeBatchDeleteLayers still deletes unlocked items and supports ignoreLocks for remote sync', () => {
    const unlockedRes = computeBatchDeleteLayers(tree, ['unlocked-root'], 'unlocked-root');
    expect(unlockedRes.deletedIds).toEqual(['unlocked-root']);
    expect(unlockedRes.nextLayers.some((l) => l.id === 'unlocked-root')).toBe(false);

    const remoteRes = computeBatchDeleteLayers(tree, ['locked-root'], 'locked-root', {
      ignoreLocks: true,
    });
    expect(remoteRes.deletedIds).toEqual(['locked-root']);
    expect(remoteRes.nextLayers.some((l) => l.id === 'locked-root')).toBe(false);
  });

  it('exposes customizable layer.delete shortcut unassigned by default', () => {
    const cmd = DEFAULT_COMMANDS.find((c) => c.id === 'layer.delete');
    expect(cmd).toBeDefined();
    expect(cmd?.category).toBe('Layer');
    expect(cmd?.defaultShortcut).toBe('');

    const mgr = new ShortcutManager(DEFAULT_COMMANDS);
    mgr.setOverrides({ 'layer.delete': 'Ctrl+Shift+Delete' });
    const matched = mgr.matchEvent({
      key: 'Delete',
      code: 'Delete',
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
    });
    expect(matched?.id).toBe('layer.delete');
  });
});
