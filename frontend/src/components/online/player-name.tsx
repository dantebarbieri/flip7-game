import { Input } from '@/components/ui/field';
import { useIdentity } from '@/lib/accounts';
import { LONGEST_NAME } from '@/lib/online';

/** Who will be sitting down: the account's name, or whatever is typed. */
export default function PlayerName({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const { account } = useIdentity();
  if (account) {
    return (
      <p className="text-sm">
        Playing as <strong>{account.name}</strong>
      </p>
    );
  }
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-semibold">Your name</span>
      <Input value={value} maxLength={LONGEST_NAME} autoComplete="nickname" placeholder="What the others will see" onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
