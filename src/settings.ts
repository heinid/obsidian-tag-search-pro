import { App, PluginSettingTab, Setting } from 'obsidian';
import TagSearchPlugin from './main';

export class TagSearchSettingTab extends PluginSettingTab {
    plugin: TagSearchPlugin;

    constructor(app: App, plugin: TagSearchPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;

        containerEl.empty();
        containerEl.createEl('h2', { text: 'Tag Search Pro Settings' });

        new Setting(containerEl)
            .setName('Excluded Folders')
            .setDesc('Folders to exclude from search. One path per line. Example: "Templates\\nAttachments". Must match starting path precisely.')
            .addTextArea(text => text
                .setPlaceholder('Templates\nDrafts/Archive\n...')
                .setValue(this.plugin.settings.excludedFolders)
                .onChange(async (value) => {
                    this.plugin.settings.excludedFolders = value;
                    await this.plugin.saveSettings();
                })
            );
    }
}
