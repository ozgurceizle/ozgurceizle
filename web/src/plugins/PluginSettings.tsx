import {useState} from 'react';
import {Card} from '@astryxdesign/core/Card';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Switch} from '@astryxdesign/core/Switch';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Banner} from '@astryxdesign/core/Banner';
import {Divider} from '@astryxdesign/core/Divider';
import {Icon} from '@astryxdesign/core/Icon';
import {ArrowsClockwise, Plus, Trash} from '@phosphor-icons/react';

import {addRepo, refreshRepos, removeRepo, setPluginEnabled, usePluginRepos} from './pluginStore';

/**
 * Ayarlar → Eklentiler. Uygulama yalnız yasal kaynaklarla gelir; öteki
 * kaynaklar kullanıcının eklediği depolardaki eklentilerdir.
 */
export function PluginSettings() {
  const repos = usePluginRepos();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const add = async () => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      const repo = await addRepo(url);
      setUrl('');
      setNote(`${repo.name} eklendi: ${repo.plugins.length} eklenti. Kullanmak istediklerini aç.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    setBusy(true);
    setError('');
    setNote('');
    const errors = await refreshRepos();
    setBusy(false);
    if (errors.length) setError(errors.join(' · '));
    else setNote('Depolar güncellendi.');
  };

  return (
    <VStack gap={5}>
      <Text color="secondary">
        Özgürce İzle yalnız yasal kaynaklarla gelir: Internet Archive, NASA arşivi, YouTube ve resmî kanallar. Başka
        kaynaklar eklentidir. Eklentileri üçüncü kişiler yazar ve kendi depolarında yayınlar; eklentinin eriştiği
        içerikten onu yayınlayan sorumludur. Yalnız güvendiğin depoları ekle.
      </Text>

      <VStack gap={2}>
        <TextInput
          label="Depo adresi"
          placeholder="https://…/depo.json"
          value={url}
          onChange={setUrl}
        />
        <HStack gap={2} wrap="wrap">
          <Button
            label="Depo ekle"
            variant="primary"
            icon={<Icon icon={Plus} />}
            isDisabled={busy || !url.trim()}
            onClick={() => void add()}
          />
          {repos.length > 0 && (
            <Button
              label="Depoları güncelle"
              variant="secondary"
              icon={<Icon icon={ArrowsClockwise} />}
              isDisabled={busy}
              onClick={() => void refresh()}
            />
          )}
        </HStack>
      </VStack>

      {error && <Banner status="error" title={error} />}
      {note && <Banner status="success" title={note} />}

      {repos.length === 0 ? (
        <Text type="supporting" color="secondary">
          Henüz depo yok. Eklenti biçimi ve örnek bir depo: GitHub'daki docs/eklentiler klasörü.
        </Text>
      ) : (
        repos.map(repo => (
          <Card key={repo.url} padding={4}>
            <VStack gap={3}>
              <HStack gap={2} vAlign="center">
                <StackItem size="fill">
                  <VStack gap={0.5}>
                    <Heading level={4}>{repo.name}</Heading>
                    <Text type="supporting" color="secondary" maxLines={1}>
                      {repo.url}
                    </Text>
                  </VStack>
                </StackItem>
                <Button
                  label="Kaldır"
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={Trash} />}
                  onClick={() => removeRepo(repo.url)}
                />
              </HStack>
              <Divider />
              {repo.plugins.length === 0 ? (
                <Text type="supporting" color="secondary">
                  Bu depoda eklenti yok.
                </Text>
              ) : (
                repo.plugins.map(plugin => (
                  <Switch
                    key={plugin.id}
                    label={`${plugin.name} · ${plugin.version}`}
                    description={plugin.description || (plugin.supportsSeries ? 'Film ve dizi' : 'Film')}
                    value={Boolean(repo.enabled[plugin.id])}
                    onChange={on => setPluginEnabled(repo.url, plugin.id, on)}
                  />
                ))
              )}
            </VStack>
          </Card>
        ))
      )}
    </VStack>
  );
}
