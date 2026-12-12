export type FocusedPaneComposerControls = {
  focusComposer: () => boolean;
  setComposerText: (text: string) => void;
  setSlashSelectedIndex: (index: number) => void;
  prefillSkillChip: (skillName: string) => void;
};
