import torch
import torch.nn as nn
from torch.nn import functional as F

batch_size = 32  
block_size = 8
max_iters = 3000
eval_interval = 300
learning_rate = 1e-3
device = 'cuda' if torch.cuda.is_available() else 'cpu'
eval_iters = 100
n_embd = 64
n_head = 4
n_layer = 6
dropout = 0.2

torch.manual_seed(1337)

with open('input.txt', 'r', encoding='utf-8') as f:
    text = f.read()

chars = sorted(list(set(text)))

vocab_size = len(chars)

itos = {i: ch for i, ch in enumerate(chars)}
stoi = {ch: i for i, ch in enumerate(chars)}

encode = lambda s: [stoi[c] for c in s]    # encoder: take a string, output a list of integers
decode = lambda l: ''.join([itos[i] for i in l])  # decoder: take a list of integers, output a string

data = torch.tensor(encode(text), dtype=torch.long)

n = int(0.9 * len(data))
train_data = data[:n]
val_data = data[n:]



def get_batch(split):
    # 生成一个小批量数据
    data = train_data if split == 'train' else val_data
    ix = torch.randint(len(data) - block_size, (batch_size,))   # 生成batch_size形状的随机整数张量，数值范围是[0, high), 形如[3, 23, 12] 
    x = torch.stack([data[i:i + block_size] for i in ix])   # 生成一个形状为(batch_size, block_size)的张量，每一行是一个长度为block_size的序列
    y = torch.stack([data[i + 1:i + block_size + 1] for i in ix])   # 生成一个形状为(batch_size, block_size)的张量，每一行是x对应的下一个字符序列
    x, y = x.to(device), y.to(device)
    return x, y


@torch.no_grad()
def estimate_loss():
    out = {}
    model.eval()
    for split in ['train','val']:
        losses = torch.zeros(eval_iters)
        for k in range(eval_iters):
            X, Y = get_batch(split)
            logits, loss = model(X, Y)
            losses[k] = loss.item()
        out[split] = losses.mean()
    model.train()
    return out

class Head(nn.Module):
    """注意力头"""

    def __init__(self, head_size):
        super().__init__()
        self.key = nn.Linear(n_embd, head_size, bias=False)
        self.query = nn.Linear(n_embd, head_size, bias=False)
        self.value = nn.Linear(n_embd, head_size, bias=False)
        self.register_buffer('tril', torch.tril(torch.ones(block_size, block_size)))

        self.dropout = nn.Dropout(dropout)

    def forward(self, x):
        B, T, C = x.shape
        k = self.key(x)
        q = self.query(x)
        v = self.value(x)

        wei = q @ k.transpose(-2, -1) * C ** -0.5
        wei = wei.masked_fill(self.tril[:T, :T] == 0, float('-inf'))
        wei = F.softmax(wei, dim=-1)

        out = wei @ v
        return out
    
class MultiHeadAttention(nn.Module):
    """多头注意力"""

    def __init__(self, head_size, num_heads):
        super().__init__()
        self.heads = nn.ModuleList([Head(head_size) for _ in range(num_heads)])
        self.proj = nn.Linear(num_heads * head_size, n_embd)    
        # 因为各头输出拼接后维度是 num_heads * head_size，这里做线性变换聚合多头信息，还原为 n_embd
        self.dropout = nn.Dropout(dropout)

    def forward(self, x):
        out = torch.cat([h(x) for h in self.heads], dim=-1)  # 沿最后一个维度拼接各头输出，得到 (B, T, num_heads * head_size)
        out = self.proj(out)    # 线性变换聚合多头信息，还原为 (B, T, n_embd)
        return out
    
class FeedForward(nn.Module):
    """前馈神经网络"""

    def __init__(self, n_embd):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(n_embd, 4 * n_embd),   # 扩展维度
            nn.ReLU(),
            nn.Linear(4 * n_embd, n_embd),   # 压缩回原维度
            nn.Dropout(dropout),
        )

    def forward(self, x):
        return self.net(x)
    
class Block(nn.Module):
    """transformer块,融合上面的各个模块"""

    def __init__(self, n_embd, n_head):
        super().__init__()
        head_size = n_embd // n_head
        self.sa = MultiHeadAttention(head_size, n_head)
        self.ffwd = FeedForward(n_embd)
        self.ln1 = nn.LayerNorm(n_embd)   # 对多头注意力输出做归一化
        self.ln2 = nn.LayerNorm(n_embd)
    
    def forward(self, x):
        x = x + self.sa(self.ln1(x))    # 类似残差连接的方式，将多头注意力的输出加到原输入上
        x = x + self.ffwd(self.ln2(x))  # 类似残差连接的方式，将前馈神经网络的输出加到原输入上
        return x
    

class BigramLanguageModel(nn.Module):
    def __init__(self):
        super().__init__()

        self.token_embedding_table = nn.Embedding(vocab_size, n_embd)   # token embedding  
        self.position_embedding_table = nn.Embedding(block_size, n_embd)   # position embedding
        self.blocks = nn.Sequential(*[Block(n_embd, n_head=n_head) for _ in range(n_layer)])   # transformer blocks
        self.ln_f = nn.LayerNorm(n_embd)
        self.lm_head = nn.Linear(n_embd, vocab_size)

    def forward(self, idx, targets = None):
        B, T = idx.shape

        tok_emb = self.token_embedding_table(idx)
        pos_emb = self.position_embedding_table(torch.arange(T, device=device)) #生成一个形状为(T, n_embd)的张量，表示每个位置的embedding
        x = tok_emb + pos_emb

        x = self.blocks(x)
        x = self.ln_f(x)
        logits = self.lm_head(x)    # 形状为(B, T, vocab_size)

        if targets is None:
            loss = None
        else:
            B, T, C = logits.shape
            logits = logits.view(B*T, C)
            targets = targets.view(B*T)
            loss = F.cross_entropy(logits, targets)

        return logits, loss

    def generate(self, idx, max_new_tokens):

        for _ in range(max_new_tokens):

            idx_cond = idx[:, -block_size:]   # 保留最近的block_size个token作为上下文
            logits, loss = self(idx_cond)
            logits = logits[:, -1, :]
            probs = F.softmax(logits, dim=-1)
            idx_next = torch.multinomial(probs, num_samples=1)   # 从概率分布中采样下一个token
            idx = torch.cat((idx, idx_next), dim=1)
        
        return idx

model = BigramLanguageModel()
m = model.to(device)

optimizer = torch.optim.AdamW(m.parameters(), lr=learning_rate)

for iter in range(max_iters):

    # every once in a while evaluate the loss on train and val sets
    if iter % eval_interval == 0 :
        losses = estimate_loss()
        print(f"step {iter}: train loss {losses['train']:.4f}, val loss {losses['val']:.4f}")

    # sample a batch of data
    xb, yb = get_batch('train')

    # evaluate the loss
    logits, loss = model(xb, yb)
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    optimizer.step()

# save model
torch.save(model.state_dict(), 'model.pth')

# load model
model = BigramLanguageModel()
model.load_state_dict(torch.load('model.pth', map_location=device))
model = model.to(device)
model.eval()

# 设置生成参数
context = "The"          # 初始上下文（必须是训练数据中存在的字符序列）
max_new_tokens = 100     # 要生成的字符数

# 将上下文编码为张量
context_idx = torch.tensor(encode(context), dtype=torch.long).unsqueeze(0).to(device)

# 生成
with torch.no_grad():
    generated_idx = model.generate(context_idx, max_new_tokens=max_new_tokens)

# 解码并打印
generated_text = decode(generated_idx[0].tolist())
print(generated_text)

#generate from the model
context = torch.zeros((1,1), dtype=torch.long, device=device)
print(decode(m.generate(context, max_new_tokens=100)[0].tolist()))