import re
def run(data):
    text=data['text']
    if not isinstance(text,str): raise ValueError('Expected text')
    return {'emails':re.findall(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}',text),'words':len(text.split())}
