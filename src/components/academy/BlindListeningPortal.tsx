import React, { useState } from 'react';
import { BlindChoice, BlindReasonTag, BlindTestItem } from '../../types/blindListening';
import { blindListeningService } from '../../services/knowledge/blindListeningService';

interface BlindListeningPortalProps {
  items: BlindTestItem[];
  onComplete: () => void;
}

const REASON_TAGS: { value: BlindReasonTag; label: string }[] = [
  { value: 'clearer_vocal', label: 'Clearer Vocal' },
  { value: 'better_low_end', label: 'Better Low End' },
  { value: 'less_harsh', label: 'Less Harsh' },
  { value: 'more_punch', label: 'More Punch' },
  { value: 'better_balance', label: 'Better Balance' },
  { value: 'more_emotional', label: 'More Emotional' },
  { value: 'release_ready', label: 'Release Ready' }
];

export const BlindListeningPortal: React.FC<BlindListeningPortalProps> = ({ items, onComplete }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedChoice, setSelectedChoice] = useState<BlindChoice | null>(null);
  const [selectedReasons, setSelectedReasons] = useState<BlindReasonTag[]>([]);
  const [comment, setComment] = useState('');

  const currentItem = items[currentIndex];

  if (!currentItem) {
    return (
      <div className="bg-gray-900 p-8 rounded-lg text-white text-center">
        <h2 className="text-2xl font-bold mb-4">Internal Evaluation Complete</h2>
        <p className="text-gray-400">Thank you for your un-biased feedback.</p>
      </div>
    );
  }

  const handleReasonToggle = (tag: BlindReasonTag) => {
    setSelectedReasons(prev => 
      prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
    );
  };

  const handleSubmit = () => {
    if (!selectedChoice) return;
    
    blindListeningService.submitVote(currentItem, selectedChoice, selectedReasons, comment);
    
    if (currentIndex < items.length - 1) {
      setCurrentIndex(currentIndex + 1);
      setSelectedChoice(null);
      setSelectedReasons([]);
      setComment('');
    } else {
      onComplete();
    }
  };

  return (
    <div className="bg-gray-900 text-white p-8 rounded-lg max-w-3xl mx-auto shadow-2xl border border-gray-800">
      <div className="text-center mb-8">
        <h2 className="text-3xl font-bold text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-indigo-500 mb-2">
          Which version would you release?
        </h2>
        <p className="text-gray-400">Track {currentIndex + 1} of {items.length}</p>
      </div>

      <div className="flex gap-4 justify-center mb-8">
        <div className="bg-gray-800 p-4 rounded-lg flex-1 text-center">
          <h3 className="text-lg font-semibold mb-2">Track A</h3>
          {/* Mock Transport */}
          <button className="bg-blue-600 hover:bg-blue-500 px-6 py-2 rounded-full font-medium transition-colors">
            Play A
          </button>
        </div>
        <div className="bg-gray-800 p-4 rounded-lg flex-1 text-center">
          <h3 className="text-lg font-semibold mb-2">Track B</h3>
          {/* Mock Transport */}
          <button className="bg-indigo-600 hover:bg-indigo-500 px-6 py-2 rounded-full font-medium transition-colors">
            Play B
          </button>
        </div>
      </div>

      <div className="mb-8">
        <h4 className="text-gray-400 text-sm font-semibold uppercase tracking-wider mb-4">Your Vote</h4>
        <div className="flex gap-4">
          {(['A', 'B', 'tie', 'unsure'] as BlindChoice[]).map(choice => (
            <button
              key={choice}
              onClick={() => setSelectedChoice(choice)}
              className={`flex-1 py-3 rounded-lg font-bold border-2 transition-all ${
                selectedChoice === choice 
                  ? 'border-blue-500 bg-blue-500/20 text-blue-400' 
                  : 'border-gray-700 hover:border-gray-500 text-gray-400'
              }`}
            >
              {choice.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-8">
        <h4 className="text-gray-400 text-sm font-semibold uppercase tracking-wider mb-4">Why? (Select all that apply)</h4>
        <div className="flex flex-wrap gap-2">
          {REASON_TAGS.map(tag => (
            <button
              key={tag.value}
              onClick={() => handleReasonToggle(tag.value)}
              className={`px-4 py-2 rounded-full text-sm font-medium transition-colors ${
                selectedReasons.includes(tag.value)
                  ? 'bg-indigo-500 text-white'
                  : 'bg-gray-800 text-gray-400 hover:bg-gray-700'
              }`}
            >
              {tag.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-8">
        <textarea
          placeholder="Optional notes..."
          value={comment}
          onChange={e => setComment(e.target.value)}
          className="w-full bg-gray-800 border border-gray-700 rounded-lg p-4 text-white focus:outline-none focus:border-blue-500 resize-none h-24"
        />
      </div>

      <button
        onClick={handleSubmit}
        disabled={!selectedChoice}
        className="w-full py-4 bg-gradient-to-r from-blue-600 to-indigo-600 rounded-lg font-bold text-lg disabled:opacity-50 disabled:cursor-not-allowed hover:from-blue-500 hover:to-indigo-500 transition-all"
      >
        Submit Evaluation
      </button>
    </div>
  );
};
